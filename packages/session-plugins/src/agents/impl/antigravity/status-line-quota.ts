import { lstat, mkdtemp, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { PtyProcess } from '@gugu/session-core/pty';
import { NodePtySpawner } from '@gugu/session-core/pty/node';
import type { AgentAuthContext, AgentAuthStatus, SubscriptionUsageReading, SubscriptionUsageWindow } from '@gugu/session-core/agents/plugins';
import type { HelpLink } from '@gugu/session-core/acp';
import { log } from '@gugu/session-shared/logger';
import { clampPercent, finiteNumber, usageUnavailable } from '../../helpers/subscription';
import { accountFingerprint, createAgyProbeProfile } from './acp-tier';
import { agyRefusals, type AgyRefusal } from './refusal';
import { rememberAgyAccount } from './account-memory';

/**
 * Antigravity quota, as agy itself reports it to a custom status line.
 *
 * ## Why this route
 *
 *  · Gugu never touches agy's credentials: no token file is read, no token is exchanged, no Google endpoint is called.
 *    agy signs in the way it always does (keychain, Secret Service, or its file storage) and picks the account itself.
 *  · `agy usage` / `agy -p /usage` pass agy's one-shot eligibility gate, which refuses some accounts whose chat works
 *    ("not currently available in your location"). The interactive CLI shows the same account's quota.
 *  · The interactive CLI pipes its state as JSON to the `statusLine` command on every state change
 *    (https://antigravity.google/docs/cli/statusline). One payload carries both `email` (the signed-in account) and
 *    `quota` (`{<bucket id>: {remaining_fraction, reset_time, disabled?}}`), so the figures and the account they belong
 *    to come from the same snapshot.
 *  · `agy acp` advertises no quota: its `initialize` lists only `_meta.antigravity.{tier,systemPrompt,autoReview}`, and
 *    its `usage_update` is the context window.
 *
 * ## How
 *
 * agy runs interactively in a pseudo-terminal (node-pty, the same one Gugu's terminal sessions use; ConPTY on Windows) on
 * a probe profile of the account (`createAgyProbeProfile`: the same sign-in, no MCP servers, never the person's own
 * `~/.gemini`). `--settings` ("for this
 * session only, never saved") points `statusLine` at a command that appends each payload to a file in the probe's scratch
 * directory, which is agy's working directory. The first payload with both `email` and `quota` is the reading, and the
 * process tree is stopped.
 *
 * agy runs the status-line command through the platform shell, in its own working directory. Measured on agy 1.5.32 in
 * Windows 11 (signed out, payloads still arrive as `authenticating`): `%USERNAME%` expands and `$env:USERNAME` does not,
 * so it is cmd, also with `SHELL=/bin/sh` in its environment; a relative file name lands in the working directory; a
 * double quote inside the command breaks it (nothing runs), so the command names the file without a path or quotes.
 *
 * Measured on agy 1.5.27 (a signed-in macOS keychain account): the first payloads are `authenticating` with neither field
 * (agy is still loading its sign-in), then `initializing` with `email`, then `quota` arrives while still `initializing`,
 * before any prompt and with agy's own question whether to trust the folder still open. Nothing is ever typed: a
 * keystroke would answer whatever agy shows first (the trust question, or the sign-in menu of a signed-out agy).
 * Still `authenticating` when the time is up ⇒ not signed in.
 *
 * An account whose quota request Google refuses (403, e.g. it must be verified first) stays `initializing` with `email`
 * and never reports a quota (agy 1.6.4, measured). The probe's own log holds the refusal (./refusal.ts), so it is the
 * answer for that account.
 */

const TIMEOUT_MS = 30_000;
const POLL_MS = 250;
/** The pty's tree gets SIGTERM, then SIGKILL two seconds later (PosixPtyTerminator); ConPTY closes at once. */
const STOP_MS = 5_000;
const STATUS_FILE = 'status.jsonl';
const LOG_FILE = 'agy.log';
/** One payload per line: cmd's `more` ends each with a line break, `cat` does not. */
const STATUS_LINE_COMMAND = process.platform === 'win32'
  ? `more >> ${STATUS_FILE}`
  : `cat >> ${STATUS_FILE}; echo >> ${STATUS_FILE}`;

/**
 * The bucket ids agy 1.5.27 reports in the status line (measured), under the groups its `/usage` panel names
 * (https://antigravity.google/docs/cli/commands/usage: "Gemini models … and Claude and GPT models … share a weekly
 * limit and a five-hour limit").
 */
const ANTIGRAVITY_QUOTA_BUCKETS: Record<string, { group: string; windowMinutes: number }> = {
  'gemini-5h': { group: 'Gemini models', windowMinutes: 300 },
  'gemini-weekly': { group: 'Gemini models', windowMinutes: 10_080 },
  '3p-5h': { group: 'Claude and GPT models', windowMinutes: 300 },
  '3p-weekly': { group: 'Claude and GPT models', windowMinutes: 10_080 },
};

type AgyStatusLine = { email?: unknown; quota?: unknown; agent_state?: unknown };

export async function readAntigravityStatusLineQuota(
  ctx: AgentAuthContext, signIn: AgentAuthStatus, timeoutMs = TIMEOUT_MS,
): Promise<SubscriptionUsageReading> {
  let answer: Awaited<ReturnType<typeof captureStatusLine>>;
  const generation = ctx.env.GEMINI_HOME?.trim() ? await accountFingerprint(ctx) : null;
  try {
    answer = await captureStatusLine(ctx, timeoutMs);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  const reading = quotaFromStatusLine(answer.payload, signIn.kind === 'authenticated' ? signIn.account : undefined, answer.refused);
  // The row of a keychain sign-in names this account from now on, while the sign-in stays the same (./account-memory.ts).
  if (reading.kind === 'windows' && reading.account) {
    await rememberAgyAccount(ctx, generation, reading.account)
      .catch((error: unknown) => log.warn('Antigravity account could not be remembered', { error }));
  }
  return reading;
}

/**
 * The reading from one status-line payload. The figures, and a refusal to give them, belong to `email`; when the row
 * names an account and it is not that one, neither is shown. A known group or window agy leaves out is listed as not
 * reported, never filled in.
 */
export function quotaFromStatusLine(payload: AgyStatusLine, rowAccount: string | undefined, refused?: AgyRefusal): SubscriptionUsageReading {
  const account = accountFor(payload, rowAccount);
  if (typeof account !== 'string') return account;
  if (refused) return failed(refused.message, refused.helpLink);
  const quota = payload.quota && typeof payload.quota === 'object' && !Array.isArray(payload.quota)
    ? payload.quota as Record<string, Record<string, unknown> | undefined> : null;
  if (!quota) return failed('agy 报了账号，但没有报额度。');
  const windows: SubscriptionUsageWindow[] = [];
  const notReported: Array<{ group: string; windowMinutes: number; disabled?: true }> = [];
  for (const [id, known] of Object.entries(ANTIGRAVITY_QUOTA_BUCKETS)) {
    const bucket = quota[id];
    const remaining = finiteNumber(bucket?.remaining_fraction);
    if (bucket?.disabled === true) { notReported.push({ ...known, disabled: true }); continue; }
    if (remaining === undefined) { notReported.push(known); continue; }
    const resetsAt = typeof bucket?.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
    windows.push({
      ...known,
      usedPercent: clampPercent(Math.round((1 - remaining) * 1000) / 10),
      // A window with nothing used reports the epoch as its reset: there is none.
      ...(Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}),
    });
  }
  const unknown = Object.keys(quota).filter(id => !(id in ANTIGRAVITY_QUOTA_BUCKETS));
  if (unknown.length) log.warn('Antigravity status line reported quota buckets Gugu does not know', { buckets: unknown });
  if (!windows.length) return failed('agy 报的额度里没有咕咕认得的额度组。');
  return { kind: 'windows', windows, account, ...(notReported.length ? { notReported } : {}), readAt: Date.now() };
}

/** The account a payload is about, or why the row shows nothing of it. */
function accountFor(payload: AgyStatusLine, rowAccount: string | undefined): string | SubscriptionUsageReading {
  if (payload.agent_state === 'authenticating') return usageUnavailable('not-signed-in', { replacesPrevious: true });
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  if (!email) return failed('agy 没说它登的是哪个账号，额度不显示。');
  if (rowAccount && rowAccount.trim().toLowerCase() !== email.toLowerCase()) {
    return usageUnavailable('account-mismatch', { replacesPrevious: true, message: 'agy 当前登录的账号与这一行的账号不是同一个，额度不显示。' });
  }
  return email;
}

function failed(message: string, helpLink?: HelpLink): SubscriptionUsageReading {
  return usageUnavailable('error', { replacesPrevious: true, message, ...(helpLink ? { helpLink } : {}) });
}

/**
 * Run agy interactively until its status line names the account and either its quota or, in agy's log, Google's refusal
 * to give it; the probe's files go with it.
 */
async function captureStatusLine(ctx: AgentAuthContext, timeoutMs: number): Promise<{ payload: AgyStatusLine; refused?: AgyRefusal }> {
  const managed = ctx.env.GEMINI_HOME?.trim();
  if (!managed) throw new Error('宿主没给 GEMINI_HOME，找不到 agy 的账号目录。');
  const scratch = await mkdtemp(join(tmpdir(), 'gugu-agy-quota-'));
  let pty: PtyProcess | undefined;
  let exited: Promise<void> | undefined;
  try {
    const profile = await createAgyProbeProfile(managed, scratch);
    const status = join(scratch, STATUS_FILE);
    const settings = join(scratch, 'settings.json');
    const agyLog = join(scratch, LOG_FILE);
    await writeFile(settings, JSON.stringify({ statusLine: { type: 'command', command: STATUS_LINE_COMMAND } }), { mode: 0o600 });
    let exit: string | undefined;
    // No input ever reaches agy's terminal (see above).
    pty = await new NodePtySpawner().spawn({
      command: ctx.cli,
      args: ['--settings', settings, '--log-file', agyLog],
      cwd: scratch,
      cols: 120,
      rows: 40,
      env: {
        ...ctx.env, ...profile,
        AGY_CLI_DISABLE_AUTO_UPDATE: 'true', BROWSER: 'true', TERM: 'xterm-256color', SHELL: '/bin/sh',
      },
    });
    exited = new Promise(resolve => pty!.onExit(({ exitCode, signal }) => {
      exit ??= `agy 提前退出了(${signal ?? exitCode})。`;
      resolve();
    }));
    pty.onData(() => {});
    const started = Date.now();
    for (;;) {
      const payloads = (await readFile(status, 'utf8').catch(() => '')).split('\n').flatMap(line => {
        try { return line.trim() ? [JSON.parse(line) as AgyStatusLine] : []; } catch { return []; }
      });
      const answer = answerFrom(payloads, await readFile(agyLog, 'utf8').catch(() => ''));
      if (answer) return answer;
      if (exit) throw new Error(exit);
      if (Date.now() - started > timeoutMs) {
        if (payloads.at(-1)?.agent_state === 'authenticating') return { payload: { agent_state: 'authenticating' } };
        throw new Error(`agy ${Math.round(timeoutMs / 1000)} 秒内没有报出账号和额度。`);
      }
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
  } finally {
    // ConPTY can signal exit before Windows releases the working directory. Neither cleanup step
    // should replace the quota, a refusal, or the original probe error. Never log the private path.
    if (pty && exited) await stopped(pty, exited).catch((error: unknown) => {
      log.warn('Antigravity quota probe could not be stopped', { code: cleanupCode(error) });
    });
    await removeProbe(scratch).catch((error: unknown) => {
      log.warn('Antigravity quota probe directory could not be removed', { code: cleanupCode(error) });
    });
  }
}

function cleanupCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && Object.hasOwn(constants.errno, code) ? code : 'UNKNOWN';
}

// Windows can refuse to remove a process's cwd before rm even visits its contents. Remove the
// probe's private profile and logs independently, even if one of the other entries is locked.
async function clearProbe(scratch: string): Promise<void> {
  if (!(await lstat(scratch)).isDirectory()) throw new Error('Unexpected quota probe directory');
  const names = await readdir(scratch);
  const results = await Promise.allSettled(names.map(name => rm(join(scratch, name), { recursive: true, force: true })));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  await rmdir(scratch);
}

// fs.rm retries at every level of a recursive removal. Share one backoff across the whole probe.
async function removeProbe(scratch: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await clearProbe(scratch);
      return;
    } catch (error) {
      const code = cleanupCode(error);
      if (code === 'ENOENT') return;
      if (attempt >= 4 || !['EBUSY', 'ENOTEMPTY', 'EPERM', 'EMFILE', 'ENFILE'].includes(code)) throw error;
      await delay(200 * (attempt + 1));
    }
  }
}

/** What the probe has so far: the account's quota, or the account and Google's refusal to give it. */
function answerFrom(payloads: AgyStatusLine[], agyLog: string): { payload: AgyStatusLine; refused?: AgyRefusal } | undefined {
  const named = payloads.filter(payload => typeof payload.email === 'string' && payload.email);
  const reading = named.findLast(hasQuota);
  if (reading) return { payload: reading };
  const account = named.at(-1);
  const refused = account && agyRefusals(agyLog).find(refusal => refusal.method === 'retrieveUserQuotaSummary');
  return refused ? { payload: account, refused } : undefined;
}

async function stopped(pty: PtyProcess, exited: Promise<void>): Promise<void> {
  pty.kill();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), STOP_MS); }),
  ]);
  clearTimeout(timer);
  if (late) log.error('Antigravity quota probe did not exit after it was stopped', { pid: pty.getPid?.() });
}

function hasQuota(payload: AgyStatusLine): boolean {
  return !!payload.quota && typeof payload.quota === 'object' && Object.keys(payload.quota).length > 0;
}
