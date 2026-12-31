import { currentAgentPolicy, requiresIsolation } from '../../../../../edition-api/lib/agentPolicy';
import { approvedGroupWrites } from './group-writes';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import type { AgentRunContext, AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import { HarnessStartupError, type HarnessSandbox } from '@gugu/session-core/agents/plugins';
import { boxSupported } from '@gugu/session-runtime/box';
import { eq, inArray } from 'drizzle-orm';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { prepareSandboxHome, sandboxConfigFolder, sandboxConfigPin } from '@main/core/sessions/sandbox-home';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import { sessionHostCopy } from '@main/core/host-copy';
import { SANDBOX_STAYS_ON, sandboxServices } from '../../../../foundation/session-sandbox';
import { hostText } from '../../../../../shared/host-localization';

/** Whether any of these sessions runs in the sandbox: its own config says, as decided when it was created (`sandboxAtBirth`). */
export async function sessionSandboxed(...sessionIds: readonly (string | null | undefined)[]): Promise<boolean> {
  const ids = sessionIds.filter((id): id is string => !!id);
  const rows = await db.select({ config: sessions.config }).from(sessions).where(inArray(sessions.id, ids));
  return rows.some(({ config }) => config?.sandbox === true) || await requiresIsolation();
}

/** This harness's sandbox declaration on this computer; undefined = not tried there, so it cannot be turned on. */
export const harnessSandbox = (providerId: string): HarnessSandbox | undefined =>
  boxSupported() ? getPlugin(providerId).capabilities.sessionBundle.sandbox : undefined;

function requireHarnessSandbox(providerId: string): HarnessSandbox {
  const declared = harnessSandbox(providerId);
  if (!declared) throw new HarnessStartupError(hostText(sessionHostCopy().sandbox.untested, { agent: getPlugin(providerId).metadata.name }));
  return declared;
}

/**
 * @@@sandbox-at-birth - whether a new session runs in the sandbox, decided here once and kept in its config; nothing
 * changes it later. Under a sandboxed session (whoever started it, or whoever it is placed under) it always does; else only
 * when asked. Throws, in words for whoever asked, instead of starting it outside a sandbox it should be in.
 */
export async function sandboxAtBirth(input: {
  providerId: string; runtime: SessionRuntime; asked?: boolean; above?: readonly (string | null | undefined)[];
}): Promise<true | undefined> {
  const inherited = await sessionSandboxed(...input.above ?? []);
  if (inherited && input.asked === false) throw new Error(SANDBOX_STAYS_ON);
  if (!inherited && !input.asked) return undefined;
  requireHarnessSandbox(input.providerId);
  if (input.runtime !== 'acp') throw new Error(sessionHostCopy().sandbox.chatOnly);
  return true;
}

/** This start's config folder (`sandbox-home.ts`). A side chat runs in its source's as it is: that one's engine may be running there. */
async function sessionConfigRoot(input: Parameters<typeof planSandbox>[0], bring: readonly string[]): Promise<string> {
  if (input.sourceSessionId) return sandboxConfigFolder(input.sourceSessionId);
  const [row] = input.forkFromProviderSessionId && !input.providerSessionId
    ? await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, input.sessionId)) : [];
  const source = row?.config?.forkedFrom?.sessionId;
  const records = getPlugin(input.providerId).capabilities.sessionBundle.configRoot?.carryExclusions?.filter((one) => one.upgradeHistory).map(({ path }) => path) ?? [];
  return prepareSandboxHome(input.sessionId, bring, source ? { source, records } : undefined);
}

async function launchRestrictions(project: string) {
  const policy = await currentAgentPolicy();
  const restricted = new Set<string>();
  for (const path of policy?.deniedFolders ?? []) {
    if (!isAbsolute(path) || path === sep || path.split(sep).some(segment => segment === '..' || segment === '.')) throw new Error('Invalid restricted folder');
    restricted.add(path);
    if (existsSync(path)) restricted.add(await realpath(path));
  }
  for (const folder of restricted) {
    if (project === folder || project.startsWith(folder + sep)) throw new HarnessStartupError(sessionHostCopy().sandbox.homeFolder);
  }
  return { restricted, policy, network:policy?.network, deniedPrograms: policy?.deniedPrograms };
}

/**
 * Everything one sandboxed start may touch. The model has to come through one of Gugu's local services, which keep the
 * real key outside: a model added in Gugu, or Gugu credits. A harness on its own account signs in from a file every
 * command could read, so that start is refused until the sign-in can stay outside too.
 */
export async function planSandbox(
  input: { providerId: string; cwd: string; sessionId: string; sourceSessionId?: string; providerSessionId?: string | null; forkFromProviderSessionId?: string; sessionMeta?: unknown; capabilitySpawnEnv?: Record<string, string> },
  runContext: AgentRunContext,
  /** The files Gugu wrote for this start's platform model; null = it is on none. */
  platformFiles: readonly string[] | null,
): Promise<Pick<AgentRunContext, 'sandbox' | 'configRootEnv'>> {
  const declared = requireHarnessSandbox(input.providerId);
  const model = runContext.customModel?.endpoint;
  if (!model && !platformFiles) {
    throw new HarnessStartupError(sessionHostCopy().sandbox.account);
  }
  const [project, home] = await Promise.all([realpath(input.cwd), realpath(homedir())]);
  if (home === project || home.startsWith(project === sep ? sep : project + sep)) {
    throw new HarnessStartupError(sessionHostCopy().sandbox.homeFolder);
  }
  const { restricted, policy, deniedPrograms, network } = await launchRestrictions(project);
  const shared = Object.values(runContext.configRootEnv).filter((path) => isAbsolute(path));
  const bring = shared.flatMap((root) => declared.bring.map((name) => join(root, name)));
  let additional: string[] = [];
  if (policy?.sandbox && policy.writableMounts?.length) {
    // A team setting alone never establishes access to a folder on this machine.
    const { sessionBirthGroup } = await import('../sessions/session-birth-group');
    const group = await sessionBirthGroup(input.sessionId);
    if (group) {
      const { otherMachines } = await import('../sessions/session-family');
      const mounted = await otherMachines().groupFolders(group.chatId, policy.accountId);
      additional = await approvedGroupWrites(policy.writableMounts, mounted, project, home, [...shared, ...restricted]);
    }
  }
  const config = await sessionConfigRoot(input, bring);
  const [tmp, handed] = await Promise.all(['gugu-sandbox-', 'gugu-sandbox-files-'].map(async (name) => realpath(await mkdtemp(join(tmpdir(), name)))));
  const sandbox: AgentSandboxPlan = {
    write: [project, config, tmp!, ...additional],
    // The person's skills and instructions, and what Gugu wrote for this start.
    read: [handed!, ...bring.filter((path) => existsSync(path)), ...declared.given(input), ...platformFiles ?? []],
    denyWrite: [sandboxConfigPin(config)],
    hide: [...shared, ...restricted],
    deniedPrograms, network,
    loopback: [...sandboxServices(), ...(model ? [new URL(model).host] : [])],
    tmp: tmp!,
    handed: handed!,
    tmpEnv: [...(declared.tmpEnv ?? [])],
    quiet: { env: [...(declared.quiet.env ?? [])], args: [...(declared.quiet.args ?? [])] },
    failed: { ...sessionHostCopy().sandbox.start },
  };
  return { sandbox, configRootEnv: Object.fromEntries(Object.keys(runContext.configRootEnv).map((name) => [name, config])) };
}
