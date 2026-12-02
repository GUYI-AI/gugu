import type { AppCallAction, RemoteAppCaller } from '@gugu/session-core/session-record/contract';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import { workspaceFolder } from '@shared/extensions/app-runtime-protocol';
import { notOnSessionMachine, overCallLimit } from '@shared/extensions/machine-call';
import { machineVerbs } from './machine-verbs';
import { callRefusal, verbFacts, type MachineVerb, type PlaceVerb } from '@shared/extensions/bridge-protocol';
import { sessionExtensionServices as sessionServices } from '../session-extension-services';

/** Calls answered here for another machine, by the id that machine gave each: a call sent again joins its first. */
const answered = new Map<string, { at: number; result: Promise<unknown> }>();
/**
 * How long an answer is kept for a call sent again, from when the call came: the asker sends it again at most once, one
 * timeout (75 s) later, and its wait for that one is another 75 s.
 */
const APP_CALL_KEPT_MS = 3 * 60_000;
/** At most this many kept at once (each up to 1 MB): the newest, a page calling often is not stored without bound. */
const APP_CALLS_KEPT = 64;

/**
 * The other side: a page on another of the person's machines (a desktop or the phone) has one of its calls done for a
 * session on this computer. It is done as a page's call made here would be — this machine's install, switch,
 * `agents:tools` — and only when both have the same version of the App: a page and its program are one App, never two
 * halves of different releases. Each refusal carries the code the page branches on.
 */
export async function answerAppCall(caller: RemoteAppCaller, action: AppCallAction, now = Date.now()): Promise<unknown> {
  for (const [id, kept] of answered) if (now - kept.at > APP_CALL_KEPT_MS) answered.delete(id);
  const key = `${caller.deviceId}/${action.call_id}`;
  const first = answered.get(key);
  if (first) return await first.result;
  let reached = false;
  const result = (async () => {
    await admit(caller, action);
    reached = true;
    const value = await machineVerbs[action.method as MachineVerb | PlaceVerb](caller.extensionId, action.args, action.session_id ? { sessionId: action.session_id } : {}, action.handed ?? null);
    const tooLarge = overCallLimit('answer', action, value);
    if (tooLarge) throw tooLarge;
    sessionServices.log.info('[app-programs] a call done for a page on another machine', { device: caller.deviceId, app: caller.extensionId, session: action.session_id, method: action.method });
    return value;
  })();
  answered.set(key, { at: now, result });
  for (const id of answered.keys()) {
    if (answered.size <= APP_CALLS_KEPT) break;
    answered.delete(id);
  }
  // A refusal before the call is reached is not kept: asked again, it is decided again (installed meanwhile, say).
  // What came after — the answer, the program's own error, an answer too large — is that call's: one sent again joins it.
  result.catch(() => {
    if (!reached) answered.delete(key);
  });
  return await result;
}

/**
 * What a page on another machine may have done here: a verb that follows the session's machine, for a session on this
 * machine. A file call is the host's, on a file: it asks nothing of the App, whose page and rights were judged where the
 * page is. Any other is the App's own (its program, its data folder): of this App installed, the same version as its
 * page, switched on (a program also still giving agents tools).
 */
async function admit(caller: RemoteAppCaller, action: AppCallAction): Promise<void> {
  const [{ agentSessionContext }, { extensionsService }, { extensionPrograms }] = await Promise.all([
    import('@main/core/extensions/extension-agent-context'),
    import('@main/core/extensions/extensions-root'),
    import('@main/core/extensions/extension-programs'),
  ]);
  const service = extensionsService();
  const tooLarge = overCallLimit('call', action, action);
  if (tooLarge) throw tooLarge;
  if (verbFacts(action.method)?.machine !== 'place') admitAppCall(caller, action, service, extensionPrograms);
  // A project folder is only read from elsewhere: this machine holds that line too, whatever the asker's host checked.
  const folder = workspaceFolder((action.args.place ?? action.args.ref) as { workspace?: string } | null | undefined);
  if (folder && verbFacts(action.method)?.reads !== true) throw Object.assign(new Error('A folder on this computer is read-only from another one'), { code: 'denied' });
  if (action.device_id) {
    const otherMachines = await sessionServices.remoteMachines();
    if (!(await otherMachines().isThisDevice(action.device_id))) throw Object.assign(new Error('App call targets another machine'), { code: 'invalid' });
  } else if (!action.session_id || !(await agentSessionContext(action.session_id))) {
    throw Object.assign(new Error(`Session ${action.session_id} is not on this machine`), { code: 'not-found' });
  }
}

function admitAppCall(caller: RemoteAppCaller, action: AppCallAction, service: ReturnType<typeof import('@main/core/extensions/extensions-root').extensionsService>, programs: typeof import('@main/core/extensions/extension-programs').extensionPrograms): void {
  let manifest: ExtensionManifest;
  try {
    manifest = service.get(caller.extensionId).manifest;
  } catch {
    throw Object.assign(new Error(`${caller.extensionName} is not installed on this machine`), { code: 'not-installed' });
  }
  const elsewhere = notOnSessionMachine(action.method, action.args);
  if (elsewhere) throw elsewhere;
  if (manifest.version !== action.version) {
    throw Object.assign(new Error(`${caller.extensionName} is ${manifest.version} on this machine and ${action.version} where its page is; install the same version on both`), { code: 'version-mismatch' });
  }
  const capability = callRefusal(action.method, action.args, { kind: 'program', has: (word) => service.hasCapability(caller.extensionId, word) });
  if (capability) throw Object.assign(new Error(capability.message), { code: capability.code });
  const refusal = action.method === 'callProgram' ? programs.agentToolsRefusal(caller.extensionId)
    : service.isEnabled(caller.extensionId) ? null : `Extension ${caller.extensionId} is turned off`;
  if (refusal) throw Object.assign(new Error(refusal), { code: 'denied' });
}
