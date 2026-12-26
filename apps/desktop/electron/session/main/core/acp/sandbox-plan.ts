import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { resolveGuguHome } from '@gugu/core';
import { clearStandIns } from '@gugu/core/local/files/standIns';
import type { AgentRunContext, AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import { HarnessStartupError, type HarnessSandbox } from '@gugu/session-core/agents/plugins';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { readProviderSettings } from '@main/core/agents/agent-spawn-env';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { prepareSandboxHome, sandboxConfigRoot, standInRecord } from '@main/core/sessions/sandbox-home';
import { db } from '@main/db/client';
import { projects, sessions, workspaces } from '@main/db/schema';
import { events } from '@main/lib/events';
import { scriptsHeldChannel } from '@shared/core/sessions/provisionEvents';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import { projectGuard } from './project-guard';
import { rememberSandboxedProject } from './sandboxed-projects';
import { sessionHostCopy } from '@main/core/host-copy';
import { SANDBOX_STAYS_ON, sandboxServices } from '../../../../foundation/session-sandbox';
import { hostText } from '../../../../../shared/host-localization';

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
  if (!declared) throw new HarnessStartupError(hostText(sessionHostCopy().sandbox.untested, { agent: getPlugin(providerId).metadata.name }));
  // Root reads what file permissions keep from everyone else, all over the system folders the sandbox leaves readable.
  if (process.getuid?.() === 0) throw new HarnessStartupError(sessionHostCopy().sandbox.root);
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
  /** Its records are in the engine's own folder, which a sandbox does not read: the harness's switch, for new sessions, is not for it. */
  imported?: boolean;
}): Promise<true | undefined> {
  const inherited = await sessionSandboxed(...input.above ?? []);
  if (inherited && input.asked === false) throw new Error(SANDBOX_STAYS_ON);
  if (!inherited && !(input.asked ?? (!input.imported && (await readProviderSettings(input.providerId))?.sandbox))) return undefined;
  requireHarnessSandbox(input.providerId);
  if (input.runtime !== 'acp') {
    throw new Error(sessionHostCopy().sandbox[inherited || input.asked ? 'chatOnly' : 'terminalDefault']);
  }
  return true;
}

/** Folders inside the project that are open in Gugu as well: their sessions and git run outside this sandbox. */
async function openInside(project: string): Promise<string[]> {
  const rows = [...await db.select({ path: projects.path }).from(projects), ...await db.select({ path: workspaces.path }).from(workspaces)];
  const real = await Promise.all(rows.map(({ path }) => (path?.startsWith(sep) ? realpath(path).catch(() => null) : null)));
  return [...new Set(real)].filter((path): path is string => !!path?.startsWith(project + sep));
}

/** What a Gugu that was killed left in projects while its sandboxes ran. */
export const clearSandboxLeftovers = (): Promise<void> => clearStandIns(standInRecord());

/** What Gugu laid out for this start in the folder it keeps such packages in: the folder has other sessions' system prompts too. */
function packagesNamed(...start: unknown[]): string[] {
  const root = join(resolveGuguHome(process.env), 'capability-packages') + sep;
  // A path can be in a text that is JSON itself, so its quotes come escaped.
  return [...new Set(JSON.stringify(start).split(/[\\"]+/).filter((text) => text.startsWith(root)))];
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
    throw new HarnessStartupError(sessionHostCopy().sandbox.account);
  }
  const [project, home] = await Promise.all([realpath(input.cwd), realpath(homedir())]);
  if (home === project || home.startsWith(project === sep ? sep : project + sep)) {
    throw new HarnessStartupError(sessionHostCopy().sandbox.homeFolder);
  }
  const shared = Object.values(runContext.configRootEnv).filter((path) => isAbsolute(path));
  const bring = shared.flatMap((root) => declared.bring.map((name) => join(root, name)));
  const config = await sessionConfigRoot(input, bring);
  const [tmp, handed] = await Promise.all(['gugu-sandbox-', 'gugu-sandbox-files-'].map(async (name) => realpath(await mkdtemp(join(tmpdir(), name)))));
  const inside = await openInside(project);
  if (await rememberSandboxedProject(project)) events.emit(scriptsHeldChannel, {});
  const sandbox: AgentSandboxPlan = {
    write: [project, config, tmp!],
    // Gugu's tools, prompts and skills for this start, the person's skills and instructions, and this start's own settings files.
    read: [handed!, ...bring.filter((path) => existsSync(path)), ...packagesNamed(input, runContext), ...await hostFiles(input.sessionMeta)],
    keep: (await Promise.all([project, ...inside].map(projectGuard))).flat(),
    hide: shared,
    standIns: standInRecord(),
    loopback: [...sandboxServices(), ...(model ? [new URL(model).host] : [])],
    tmp: tmp!,
    handed: handed!,
    tmpEnv: [...(declared.tmpEnv ?? [])],
    failed: { ...sessionHostCopy().sandbox.start },
  };
  return { sandbox, configRootEnv: Object.fromEntries(Object.keys(runContext.configRootEnv).map((name) => [name, config])) };
}
