import { randomUUID } from 'node:crypto';
import type { AppCallAction } from '@gugu/session-core/session-record/contract';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import { appCallAction, notOnSessionMachine, overCallLimit } from '@shared/extensions/machine-call';
import { events } from '@main/lib/events';
import { appFileMachineOutdatedChannel } from '@shared/events/appEvents';
import { verbFacts } from '@shared/extensions/bridge-protocol';

/**
 * A page's calls that follow its session's machine (owner 10-16, 「页面跟着人，程序跟着数据」; `BRIDGE_VERBS` rows with
 * `machine`: the App's data folder and its program) are done on the machine that session is on — the rule the right
 * panel's Files and Review follow (owner 09-25). Every other place (a chat's panel, the dock, the background page) has no
 * machine of its own and keeps this computer's. Across machines the call is `agentSession.app_call` over `taskhost.call`,
 * beside an App's `message`; there it is that machine's call, with its install, consent and switches, done
 * by the same `machineVerbs` a page there calls.
 */

/** A session not on this computer, and the machine it is on. Sessions never move machines, so a found one is kept. */
export type SessionMachine = { deviceId: string; deviceLabel: string | null; projectId: string | null; agentId: string | null };
const machines = new Map<string, SessionMachine>();

/**
 * The machine a session is on, when it is not this one: null for a session of this computer. Asked of the person's
 * other online machines (the list `dispatch` to an agent and `files` across machines read); a session none of them has throws
 * `not-found`, naming the machines that could not be asked.
 */
export async function sessionMachine(sessionId: string): Promise<SessionMachine | null> {
  const { agentSessionContext } = await import('@main/core/extensions/extension-agent-context');
  if (await agentSessionContext(sessionId)) return null;
  const known = machines.get(sessionId);
  if (known) return known;
  const { otherMachines } = await import('@main/core/sessions/session-family');
  const { found, unreached } = await otherMachines().sessionHome(sessionId);
  if (found?.listsAgents) {
    const { deviceId, label, session } = found;
    const machine = { deviceId, deviceLabel: label, projectId: session.projectId || null, agentId: session.agent ? `user:${session.agent.userId}` : null };
    machines.set(sessionId, machine);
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
  return machines.get(sessionId);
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

/**
 * This computer's page has one of those calls done on the machine its session is on: `{ there: false }` for a session of
 * this computer. The id of the call travels with it, so a request sent again after a lost answer joins the call already
 * made there instead of making a second one.
 */
export async function callOnSessionMachine(
  app: { extensionId: string; manifest: ExtensionManifest },
  sessionId: string | { deviceId: string },
  method: string,
  args: Record<string, unknown>,
  workedByAgent: boolean,
  handed?: AppCallAction['handed'],
): Promise<{ there: false } | { there: true; value: unknown }> {
  const { otherMachines } = await import('@main/core/sessions/session-family');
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
  events.emit(appFileMachineOutdatedChannel, { deviceId: machine.deviceId, label });
  return Object.assign(new Error(`咕咕 on ${label} is too old for this file call: update it (Settings, Devices)`), {
    code: 'machine-outdated',
    detail: { reason: 'machine-outdated', machine: label, deviceId: machine.deviceId },
  });
}
