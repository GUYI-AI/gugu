import { windowApps } from './app-window-state';
import { randomUUID } from 'node:crypto';
import type { AppCallAction } from '@gugu/session-core/session-record/contract';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import { appCallAction, notOnSessionMachine, overCallLimit } from '@shared/extensions/machine-call';
import * as sessionServices from '../session-extension-services';
import { appFileMachineOutdatedChannel } from '@shared/events/appEvents';
import { verbFacts } from '@shared/extensions/bridge-protocol';

/**
 * Owner 10-16「页面跟着人，程序跟着数据」: `BRIDGE_VERBS` with `machine` follow the session, as Files and Review do.
 * Chat panels, the dock and background pages use this computer. Remote `agentSession.app_call` travels over `taskhost.call`
 * and uses the destination's install, consent and switches before running its usual `machineVerbs`.
 */
/** A session not on this computer, and the machine it is on. Sessions never move machines, so a found one is kept. */
// Owner 10-16:「页面跟着人，程序跟着数据」. The page can be local while the App's program and data calls follow the session machine.
export type SessionMachine = { deviceId: string; deviceLabel: string | null; projectId: string | null; chatId: string | null; agentId: string | null };

/**
 * The machine a session is on, when it is not this one: null for a session of this computer. Asked of the person's
 * other online machines (the list `dispatch` to an agent and `files` across machines read); a session none of them has throws
 * `not-found`, naming the machines that could not be asked.
 */
export async function sessionMachine(sessionId: string): Promise<SessionMachine | null> {
  const owner = windowApps;
  const { agentSessionContext } = await import('@main/core/apps/app-agent-context');
  owner.check();
  const local = await agentSessionContext(sessionId);
  owner.check();
  if (local) return null;
  const known = owner.machines.get(sessionId);
  if (known) return known;
  const otherMachines = await sessionServices.remoteMachines();
  owner.check();
  const { found, unreached } = await otherMachines().sessionHome(sessionId);
  owner.check();
  if (found?.listsAgents) {
    const { deviceId, label, session } = found;
    const machine = { deviceId, deviceLabel: label, projectId: session.projectId || null, chatId: session.bornInChatId ?? null, agentId: session.agent ? `user:${session.agent.userId}` : null };
    owner.machines.set(sessionId, machine);
    return machine;
  }
  if (found) unreached.push({ deviceId: found.deviceId, label: found.label, detail: `"${found.label}" (device:${found.deviceId}) runs a gugu too old to list its agents; it updates itself when idle` });
  const tail = unreached.length ? ` (not asked: ${unreached.map((machine) => machine.label ?? machine.detail).join(', ')})` : '';
  throw Object.assign(new Error(`Session ${sessionId} is not on this computer or on your other online computers${tail}`), {
    code: unreached.length ? 'unavailable' : 'not-found',
  });
}

/** The machines found so far, for whoever asks which pages a machine's push is for. */
export function knownSessionMachine(sessionId: string): SessionMachine | undefined {
  return windowApps.machines.get(sessionId);
}

/** The cross-machine codes, as a page reads them: the machine is offline, too old, not reachable or did not answer. */
const UNAVAILABLE = new Set([
  'SESSION_DEVICE_OFFLINE',
  'SESSION_DEVICE_OUTDATED',
  'SESSION_DEVICE_UNREACHABLE',
  'SESSION_DEVICE_NO_ANSWER',
  'SESSION_DEVICE_SIGN_IN_REQUIRED',
  'SESSION_DEVICE_UNKNOWN',
]);

/** A local session returns `{ there: false }`. A remote call's id lets a retry after a lost reply join it. */
export async function callOnSessionMachine(
  app: { extensionId: string; manifest: ExtensionManifest },
  sessionId: string | { deviceId: string },
  method: string,
  args: Record<string, unknown>,
  workedByAgent: boolean,
  handed?: AppCallAction['handed'],
): Promise<{ there: false } | { there: true; value: unknown }> {
  const otherMachines = await sessionServices.remoteMachines();
  const machine = typeof sessionId === 'string' ? await sessionMachine(sessionId)
    : await otherMachines().isThisDevice(sessionId.deviceId) ? null : sessionId;
  if (!machine) return { there: false };
  const invalid = notOnSessionMachine(method, args);
  if (invalid) throw invalid;
  const fileCall = verbFacts(method)?.machine === 'place';
  if (workedByAgent && method === 'callProgram') {
    throw Object.assign(new Error('A page an agent works calls its program on this computer only; this session is on another machine'), { code: 'invalid' });
  }
  const action = appCallAction(sessionId, app.manifest.version, method, args, randomUUID(), handed);
  const tooLarge = overCallLimit('call', action, action);
  if (tooLarge) throw tooLarge;
  try {
    return { there: true, value: await otherMachines().appCall({ extensionId: app.extensionId, extensionName: app.manifest.name }, machine.deviceId, action) };
  } catch (error) {
    // That machine's offline / too old / unreachable / silent, as the page reads it: `unavailable`; its own refusals keep their code.
    const code = (error as { code?: unknown } | null)?.code;
    if (fileCall && oldFileInterface(method, error)) throw machineOutdated(machine);
    if (typeof code === 'string' && UNAVAILABLE.has(code)) throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: 'unavailable', ...('deviceLabel' in machine && machine.deviceLabel ? { detail: { reason: 'machine-unavailable', machine: machine.deviceLabel } } : {}) });
    throw error;
  }
}

/**
 * A file call its machine does not have, as that machine says it: too old to have the channel or the verb, or from before
 * file calls stopped asking for the App's version (`admit`). Nothing else is: its own refusals of a call it has stay its own.
 */
function oldFileInterface(method: string, error: unknown): boolean {
  const { code } = (error ?? {}) as { code?: unknown };
  if (code === 'SESSION_DEVICE_OUTDATED' || code === 'version-mismatch' || code === 'not-installed') return true;
  return code === 'invalid' && error instanceof Error && error.message.includes(`${method} is done where the page is`);
}

function machineOutdated(machine: { deviceId: string; deviceLabel?: string | null }): Error {
  const label = machine.deviceLabel ?? machine.deviceId;
  sessionServices.events.emit(appFileMachineOutdatedChannel, { deviceId: machine.deviceId, label });
  return Object.assign(new Error(`咕咕 on ${label} is too old for this file call: update it (Settings, Devices)`), {
    code: 'machine-outdated',
    detail: { reason: 'machine-outdated', machine: label, deviceId: machine.deviceId },
  });
}
