import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnOwnedChild, type OwnedChild } from '@gugu/session-core/exec';
import type { AgentAuthContext, AgentAuthStatus, SubscriptionUsageReading, SubscriptionUsageWindow } from '@gugu/session-core/agents/plugins';
import { log } from '@gugu/session-shared/logger';
import { clampPercent, finiteNumber, usageUnavailable } from '../../helpers/subscription';
import { accountFingerprint, createAgyProbeRoot } from './acp-tier';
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
 * agy runs interactively in a pseudo-terminal (`script`) on a probe copy of the account's root (`createAgyProbeRoot`: the
 * same sign-in, no MCP servers). `--settings` ("for this session only, never saved") points `statusLine` at a command that
 * appends each payload to a file in the probe's scratch directory. The first payload with both `email` and `quota` is the
 * reading, and the process tree is stopped.
 *
 * Measured on agy 1.5.27 (a signed-in macOS keychain account): the first payloads are `authenticating` with neither field
 * (agy is still loading its sign-in), then `initializing` with `email`, then `quota` arrives while still `initializing`,
 * before any prompt and with agy's own question whether to trust the folder still open. Nothing is ever typed: a
 * keystroke would answer whatever agy shows first (the trust question, or the sign-in menu of a signed-out agy).
 * Still `authenticating` when the time is up ⇒ not signed in.
 */

const TIMEOUT_MS = 30_000;
const POLL_MS = 250;
const STATUS_FILE = 'status.jsonl';

/**
 * The bucket ids agy 1.5.27 reports in the status line (measured), under the groups its `/usage` panel names
 * (https://antigravity.google/docs/cli/commands/usage: "Gemini models … and Claude and GPT models … share a weekly
 * limit and a five-hour limit").
 */
export const ANTIGRAVITY_QUOTA_BUCKETS: Record<string, { group: string; windowMinutes: number }> = {
  'gemini-5h': { group: 'Gemini models', windowMinutes: 300 },
  'gemini-weekly': { group: 'Gemini models', windowMinutes: 10_080 },
  '3p-5h': { group: 'Claude and GPT models', windowMinutes: 300 },
  '3p-weekly': { group: 'Claude and GPT models', windowMinutes: 10_080 },
};

export type AgyStatusLine = { email?: unknown; quota?: unknown; agent_state?: unknown };

export async function readAntigravityStatusLineQuota(
  ctx: AgentAuthContext, signIn: AgentAuthStatus, timeoutMs = TIMEOUT_MS,
): Promise<SubscriptionUsageReading> {
  let payload: AgyStatusLine;
  const generation = ctx.env.GEMINI_HOME?.trim() ? await accountFingerprint(ctx) : null;
  try {
    payload = await captureStatusLine(ctx, timeoutMs);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  const reading = quotaFromStatusLine(payload, signIn.kind === 'authenticated' ? signIn.account : undefined);
  // The row of a keychain sign-in names this account from now on, while the sign-in stays the same (./account-memory.ts).
  if (reading.kind === 'windows' && reading.account) {
    await rememberAgyAccount(ctx, generation, reading.account)
      .catch((error: unknown) => log.warn('Antigravity account could not be remembered', { error }));
  }
  return reading;
}

/**
 * The reading from one status-line payload. The figures belong to `email`; when the row names an account and it is not
 * that one, there are no figures. A known group or window agy leaves out is listed as not reported, never filled in.
 */
export function quotaFromStatusLine(payload: AgyStatusLine, rowAccount: string | undefined): SubscriptionUsageReading {
  if (payload.agent_state === 'authenticating') return usageUnavailable('not-signed-in', { replacesPrevious: true });
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  if (!email) return failed('agy 没说它登的是哪个账号，额度不显示。');
  if (rowAccount && rowAccount.trim().toLowerCase() !== email.toLowerCase()) {
    return usageUnavailable('account-mismatch', { replacesPrevious: true, message: 'agy 当前登录的账号与这一行的账号不是同一个，额度不显示。' });
  }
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
  return { kind: 'windows', windows, account: email, ...(notReported.length ? { notReported } : {}), readAt: Date.now() };
}

function failed(message: string): SubscriptionUsageReading {
  return usageUnavailable('error', { replacesPrevious: true, message });
}

/** Run agy interactively until its status line names the account and its quota; the probe's files go with it. */
async function captureStatusLine(ctx: AgentAuthContext, timeoutMs: number): Promise<AgyStatusLine> {
  const managed = ctx.env.GEMINI_HOME?.trim();
  if (!managed) throw new Error('宿主没给 GEMINI_HOME，找不到 agy 的账号目录。');
  if (process.platform === 'win32') throw new Error('Windows 上咕咕还不能在终端里起 agy，读不到它的额度。');
  const scratch = await mkdtemp(join(tmpdir(), 'gugu-agy-quota-'));
  let owned: OwnedChild<ChildProcess & { stdout: Readable; stderr: Readable }> | undefined;
  try {
    if (scratch.includes("'")) throw new Error(`临时目录名带引号:${scratch}`);
    const root = await createAgyProbeRoot(managed, scratch);
    const status = join(scratch, STATUS_FILE);
    const settings = join(scratch, 'settings.json');
    await writeFile(settings, JSON.stringify({ statusLine: { type: 'command', command: `cat >> '${status}'; echo >> '${status}'` } }), { mode: 0o600 });
    const [command, args] = inTerminal(ctx.cli, ['--settings', settings]);
    let exit: string | undefined;
    owned = spawnOwnedChild(command, args, {
      cwd: scratch,
      env: { ...ctx.env, GEMINI_HOME: root, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', BROWSER: 'true', TERM: 'xterm-256color', SHELL: '/bin/sh' },
      // No input ever reaches agy's terminal (see above). Not a pipe either: Node's pipes are sockets on macOS, where
      // `script` exits at once ("tcgetattr/ioctl: Operation not supported on socket").
      stdio: ['ignore', 'pipe', 'pipe'],
      onError: error => { exit ??= error.message; },
    });
    owned.child.on('exit', (code, signal) => { exit ??= `agy 提前退出了(${signal ?? code})。`; });
    owned.child.stdout.resume();
    owned.child.stderr.resume();
    const started = Date.now();
    for (;;) {
      const payloads = (await readFile(status, 'utf8').catch(() => '')).split('\n').flatMap(line => {
        try { return line.trim() ? [JSON.parse(line) as AgyStatusLine] : []; } catch { return []; }
      });
      const reading = payloads.findLast(payload => typeof payload.email === 'string' && payload.email && hasQuota(payload));
      if (reading) return reading;
      if (exit) throw new Error(exit);
      if (Date.now() - started > timeoutMs) {
        if (payloads.at(-1)?.agent_state === 'authenticating') return { agent_state: 'authenticating' };
        throw new Error(`agy ${Math.round(timeoutMs / 1000)} 秒内没有报出账号和额度。`);
      }
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
  } finally {
    try { await owned?.stop({ graceMs: 500 }); }
    catch (error) { log.error('Antigravity quota probe process tree did not stop', { pid: owned?.child.pid, error }); }
    await rm(scratch, { recursive: true, force: true });
  }
}

function hasQuota(payload: AgyStatusLine): boolean {
  return !!payload.quota && typeof payload.quota === 'object' && Object.keys(payload.quota).length > 0;
}

/** `script` gives agy a terminal: util-linux takes one command line (`-c`), BSD/macOS takes the argv after the log file. */
function inTerminal(cli: string, args: string[]): [string, string[]] {
  if (process.platform === 'darwin') return ['/usr/bin/script', ['-q', '/dev/null', cli, ...args]];
  return ['script', ['-q', '-e', '-c', [cli, ...args].map(quote).join(' '), '/dev/null']];
}

function quote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}
