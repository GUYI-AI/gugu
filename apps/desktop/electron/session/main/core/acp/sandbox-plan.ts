import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { resolveGuguHome } from '@gugu/core';
import type { AgentRunContext, AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import { HarnessStartupError, type HarnessSandbox } from '@gugu/session-core/agents/plugins';
import { createGitExec } from '@gugu/session-core/git/git-env';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { readProviderSettings } from '@main/core/agents/agent-spawn-env';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { prepareSandboxHome, sandboxConfigRoot } from '@main/core/sessions/sandbox-home';
import { db } from '@main/db/client';
import { sessions, workspaces } from '@main/db/schema';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import { SANDBOX_CHAT_ONLY, SANDBOX_STAYS_ON, sandboxServices } from '../../../../foundation/session-sandbox';

/** Whether any of these sessions runs in the sandbox: its own config says, as decided when it was created (`sandboxAtBirth`). */
export async function sessionSandboxed(...sessionIds: readonly (string | null | undefined)[]): Promise<boolean> {
  const ids = sessionIds.filter((id): id is string => !!id);
  const rows = await db.select({ config: sessions.config }).from(sessions).where(inArray(sessions.id, ids));
  return rows.some(({ config }) => config?.sandbox === true);
}

/** A sandboxed engine's answer can be the agent's own: with the id of another session, this one would be read as that. */
export async function requireOwnAgentSession(sessionId: string, providerSessionId: string): Promise<void> {
  const [other] = await db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.providerSessionId, providerSessionId), ne(sessions.id, sessionId)));
  if (other && await sessionSandboxed(sessionId)) throw new Error(`Sandboxed session ${sessionId} answered with the agent session of another one`);
}

/** This harness's sandbox declaration on this computer; undefined = not tried there, so it cannot be turned on. */
export const harnessSandbox = (providerId: string): HarnessSandbox | undefined =>
  process.platform === 'win32' ? undefined : getPlugin(providerId).capabilities.sessionBundle.sandbox;

export function requireHarnessSandbox(providerId: string): HarnessSandbox {
  const declared = harnessSandbox(providerId);
  if (!declared) throw new HarnessStartupError(`${getPlugin(providerId).metadata.name} 还没在沙盒里测过，不能在沙盒里运行。`);
  // Root reads what file permissions keep from everyone else, all over the system folders the sandbox leaves readable.
  if (process.getuid?.() === 0) throw new HarnessStartupError('咕咕现在是用 root 运行的，沙盒挡不住只有 root 能读的系统文件，所以不能开。请用普通用户运行咕咕，或者先关掉沙盒。');
  return declared;
}

/**
 * @@@sandbox-at-birth - whether a new session runs in the sandbox, decided here once and kept in its config; nothing
 * changes it later. Under a sandboxed session (whoever started it, or whoever it is placed under) it always does; else as
 * asked, else as the harness's switch says for new sessions. Throws, in words for whoever asked, instead of starting it
 * outside a sandbox it should be in.
 */
export async function sandboxAtBirth(input: {
  providerId: string; runtime: SessionRuntime; asked?: boolean; above?: readonly (string | null | undefined)[];
}): Promise<true | undefined> {
  const inherited = await sessionSandboxed(...input.above ?? []);
  if (inherited && input.asked === false) throw new Error(SANDBOX_STAYS_ON);
  if (!inherited && !(input.asked ?? (await readProviderSettings(input.providerId))?.sandbox)) return undefined;
  requireHarnessSandbox(input.providerId);
  if (input.runtime !== 'acp') {
    throw new Error(inherited || input.asked ? SANDBOX_CHAT_ONLY
      : '终端还不支持沙盒，请改用聊天，或在 市场 → 智能体 → 高级 里关掉这个引擎的默认沙盒。');
  }
  return true;
}

/** What the engines take orders from in a project, any of them: a sandboxed Codex must not write what Claude outside obeys. */
const projectOrders = (): string[] => pluginRegistry.getAll().flatMap(({ capabilities }) => capabilities.sessionBundle.sandbox?.keep ?? []);

/**
 * @@@git-redirect-guard - what git runs a command from in a project, and the files that say where it reads those from.
 * A real repo: keep `.git/hooks`, `.git/config` read-only, and the redirect files too — `.git/commondir` (seeded with the
 * default `.`, git's own meaning of "the common dir is this one"), `.git/config.worktree`. Read-only, the agent cannot
 * repoint git at a config it wrote. No repo, or a linked-worktree `.git` file (git already fails in the sandbox there):
 * keep the whole `.git`, so the agent cannot forge one Gugu's own `git status`/`diff` would then read.
 */
async function plannedGitGuard(project: string): Promise<string[]> {
  const gitDir = join(project, '.git');
  const stat = await lstat(gitDir).catch(() => null);
  if (!stat?.isDirectory()) return [gitDir];
  const commondir = join(gitDir, 'commondir');
  await writeFile(commondir, '.', { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  return ['.git/hooks', '.git/config', '.git/commondir', '.git/config.worktree'].map((name) => join(project, name));
}

/** The git settings whose command Gugu's own `git status` and `git fetch` run. */
const GIT_COMMANDS = /^(filter\..+\.(clean|smudge|process)|core\.(fsmonitor|sshcommand|askpass|gitproxy)|credential\.(.+\.)?helper|hook\..+\.command|remote\..+\.uploadpack)$/;

/** Files of the project that those settings name: only these, not what such a script goes on to load. */
async function gitCommandFiles(project: string): Promise<string[]> {
  const git = createGitExec({ cwd: project });
  const said = (...args: string[]) => git.exec(args).then(({ stdout }) => stdout, () => '');
  const top = (await said('rev-parse', '--show-toplevel')).trim() || project;
  const words = (await said('config', '--list', '-z')).split('\0').map((entry) => entry.split(/\n([^]*)/))
    .flatMap(([key, value]) => (GIT_COMMANDS.test(key!) ? (value ?? '').split(/[\s'"=;|&()]+/) : []));
  const files = words.filter((word) => word.includes('/')).map((word) => resolve(top, word));
  for (const word of words) if (word && !word.includes('/') && await lstat(join(top, word)).catch(() => null)) files.push(join(top, word));
  // One that is a link is run from where it leads.
  const real = await Promise.all(files.map((file) => realpath(file).catch(() => file)));
  return [...new Set([...files, ...real])].filter((file) => file.startsWith(project + sep));
}

/** The `.git/commondir` we seeded with `.` (only ever that content): removed once no sandboxed session needs it. */
async function clearSeededCommondir(project: string): Promise<void> {
  const commondir = join(project, '.git', 'commondir');
  if (await readFile(commondir, 'utf8').then((text) => text.trim() === '.', () => false)) await rm(commondir, { force: true }).catch(() => {});
}

/**
 * A Gugu that was killed leaves the empty folders srt put where a kept path was missing (`sandbox-acp-spawn.ts`). One in
 * the place of a file keeps anyone from making that file. A folder by such a name is only ever that one, and goes only if empty.
 */
export async function clearSandboxLeftovers(): Promise<void> {
  const boxed = await db.selectDistinct({ path: workspaces.path }).from(sessions)
    .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId)).where(sql`json_extract(${sessions.config}, '$.sandbox') = 1`);
  // `.git` is one of these: a sub-folder project with no repo of its own gets an empty-folder `.git` placeholder, and
  // rmdir takes it only while empty — a real repo's `.git` has content, a linked-worktree `.git` is a file, both stay.
  const files = [...projectOrders().filter((name) => name.endsWith('.json')), '.git'];
  for (const { path } of boxed) {
    if (!path) continue;
    for (const file of files) await rmdir(join(path, file)).catch(() => {});
    await clearSeededCommondir(path);
  }
}

const HOST_FILE = /\/[^"'\s]*\/gugu-platform-[\w.-]+/g;

/** The temp files Gugu wrote for this start: those its envelope names, and those such a settings file names in turn. */
async function hostFiles(envelope: unknown): Promise<string[]> {
  const namedIn = (text: string) => (text.match(HOST_FILE) ?? []).filter((path) => dirname(path) === tmpdir());
  const named = namedIn(JSON.stringify(envelope ?? null));
  const nested = await Promise.all(named.filter((path) => path.endsWith('.json')).map(async (path) => namedIn(await readFile(path, 'utf8'))));
  return [...new Set([...named, ...nested.flat()])];
}

/** This start's config folder (`sandbox-home.ts`). A side chat runs in its source's as it is: that one's engine may be running there. */
async function sessionConfigRoot(input: Parameters<typeof planSandbox>[0], bring: readonly string[]): Promise<string> {
  if (input.sourceSessionId) return sandboxConfigRoot(input.sourceSessionId);
  const [row] = input.forkFromProviderSessionId && !input.providerSessionId
    ? await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, input.sessionId)) : [];
  const source = row?.config?.forkedFrom?.sessionId;
  const records = getPlugin(input.providerId).capabilities.sessionBundle.configRoot?.carryExclusions?.filter((one) => one.upgradeHistory).map(({ path }) => path) ?? [];
  return prepareSandboxHome(input.sessionId, bring, source ? { source, records } : undefined);
}

/**
 * Everything one sandboxed start may touch. The model has to come through one of Gugu's local services, which keep the
 * real key outside: a model added in Gugu, or Gugu credits. A harness on its own account signs in from a file every
 * command could read, so that start is refused until the sign-in can stay outside too.
 */
export async function planSandbox(
  input: { providerId: string; cwd: string; sessionId: string; sourceSessionId?: string; providerSessionId?: string | null; forkFromProviderSessionId?: string; sessionMeta?: unknown },
  runContext: AgentRunContext,
  platformModel: boolean,
): Promise<Pick<AgentRunContext, 'sandbox' | 'configRootEnv'>> {
  const declared = requireHarnessSandbox(input.providerId);
  const model = runContext.customModel?.endpoint;
  if (!model && !platformModel) {
    throw new HarnessStartupError('沙盒还不支持账号登录。请给这个会话换成咕咕额度或自己添加的模型。要不带沙盒，在 市场 → 智能体 → 高级 里关掉后新建一个会话。');
  }
  const [project, home] = await Promise.all([realpath(input.cwd), realpath(homedir())]);
  if (home === project || home.startsWith(project === sep ? sep : project + sep)) {
    throw new HarnessStartupError('这个会话的文件夹包含你的整个主目录，不能在沙盒里运行。请换一个项目文件夹。');
  }
  const shared = Object.values(runContext.configRootEnv).filter((path) => isAbsolute(path));
  const bring = shared.flatMap((root) => declared.bring.map((name) => join(root, name)));
  const config = await sessionConfigRoot(input, bring);
  const [tmp, handed] = await Promise.all(['gugu-sandbox-', 'gugu-sandbox-files-'].map(async (name) => realpath(await mkdtemp(join(tmpdir(), name)))));
  const sandbox: AgentSandboxPlan = {
    write: [project, config, tmp!],
    // Gugu's tools, prompts and skills for this engine, the person's skills and instructions, and this start's own settings files.
    read: [handed!, ...bring.filter((path) => existsSync(path)), join(resolveGuguHome(process.env), 'capability-packages'), ...await hostFiles(input.sessionMeta)],
    // git runs hooks and config from the project whenever anything outside runs git there.
    keep: [...await plannedGitGuard(project), ...await gitCommandFiles(project), ...projectOrders().map((name) => join(project, name))],
    hide: shared,
    loopback: [...sandboxServices(), ...(model ? [new URL(model).host] : [])],
    tmp: tmp!,
    handed: handed!,
    tmpEnv: [...(declared.tmpEnv ?? [])],
  };
  return { sandbox, configRootEnv: Object.fromEntries(Object.keys(runContext.configRootEnv).map((name) => [name, config])) };
}
