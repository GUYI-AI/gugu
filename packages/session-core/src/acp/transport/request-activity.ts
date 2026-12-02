import type { PromptRequest, PromptResponse } from '@agentclientprotocol/sdk';
import type { AcpAgentApi, AcpClient } from '../../agents/plugins/capabilities/acp';
import type { NormalizedEvent } from '../reducer/normalized-event';
import { toSerializedError } from '@gugu/session-shared';
import { providerRejectedMissingSession } from './missing-session';

export type RequestActivityAgent = Omit<AcpAgentApi, 'prompt'> & {
  prompt(params: PromptRequest): Promise<PromptResponse>;
};

type Idle = Extract<NormalizedEvent, { kind: 'agent_state' }> & { state: 'idle' };
type ActivitySession = {
  pending: Set<string>;
  cancelled: boolean;
  result?: Idle;
  cancelledResult?: Idle;
  interrupting?: boolean;
  unadmitted: Map<string, () => void>;
};
type ObservedEvent = { kind: string; toolCallId?: string; status?: string | null };
type ActivityState = {
  sessions: Map<string, ActivitySession>;
  tools: Map<string, Set<string>>;
  boundaries: Map<string, () => void>;
  admit(sessionId: string): void;
};

/** Every provider event for a session passes here before the client sees it. */
function observeRequestActivity(
  { sessions, tools, boundaries, admit }: ActivityState,
  sessionId: string,
  event: ObservedEvent,
): void {
  if (!sessions.has(sessionId)) return;
  admit(sessionId);
  if (event.kind !== 'tool_call' && event.kind !== 'tool_update') return;
  if (!event.toolCallId) return;
  const running = tools.get(sessionId) ?? new Set<string>();
  tools.set(sessionId, running);
  if (event.status === 'completed' || event.status === 'failed') running.delete(event.toolCallId);
  else if (event.kind === 'tool_call' || event.status === 'pending' || event.status === 'in_progress') running.add(event.toolCallId);
  if (!running.size) { boundaries.get(sessionId)?.(); boundaries.delete(sessionId); }
}

function interruptAtBoundary(
  { sessions, tools, boundaries }: ActivityState,
  agent: RequestActivityAgent,
  emit: AcpClient['sessionEvent'],
) {
  return async ({ sessionId }: { sessionId: string }) => {
    const session = sessions.get(sessionId);
    if (!session || session.cancelled || session.interrupting) return;
    session.interrupting = true;
    if (tools.get(sessionId)?.size) await new Promise<void>(resolve => boundaries.set(sessionId, resolve));
    if (sessions.get(sessionId) !== session || session.cancelled) return;
    emit({ sessionId, event: { kind: 'interrupted_for_message' } });
    await agent.cancel({ sessionId });
  };
}

function settleRequest(
  { sessions, tools, boundaries }: ActivityState,
  params: PromptRequest,
  session: ActivitySession,
  requestId: string,
  event: Idle,
): Idle | undefined {
  if (event.stopReason !== 'cancelled') session.result = event;
  else session.cancelledResult = event;
  session.pending.delete(requestId);
  // A concurrent prompt's cancelled response cannot stop another live request.
  if (session.pending.size !== 0) return;
  sessions.delete(params.sessionId);
  tools.delete(params.sessionId);
  boundaries.get(params.sessionId)?.();
  boundaries.delete(params.sessionId);
  return session.cancelled ? session.cancelledResult ?? event
    : event.stopReason === 'cancelled' ? session.result ?? event : event;
}

function promptWithActivity(target: RequestActivityAgent, state: ActivityState, emit: AcpClient['sessionEvent']) {
  const { sessions, tools, admit } = state;
  return (params: PromptRequest, dispatch?: Parameters<AcpAgentApi['prompt']>[1]) => {
    const requestId = dispatch?.requestId ?? crypto.randomUUID();
    const session = sessions.get(params.sessionId) ?? { pending: new Set<string>(), cancelled: false, unadmitted: new Map<string, () => void>() };
    sessions.set(params.sessionId, session);
    const pending = session.pending;
    pending.add(requestId);
    const send = (event: NormalizedEvent) => emit({ sessionId: params.sessionId, event });
    // The request is active from dispatch; only its admission waits for the provider.
    if (pending.size === 1) send({ kind: 'agent_state', source: 'request', state: 'running' });
    const receipt = Promise.withResolvers<{ status: 'dispatched'; requestId: string }>();
    let admitted = false;
    session.unadmitted.set(requestId, () => { admitted = true; receipt.resolve({ status: 'dispatched', requestId }); });
    const finish = (event: Idle) => {
      const idle = settleRequest(state, params, session, requestId, event);
      if (idle) send(idle);
    };
    let response: Promise<PromptResponse>;
    try { response = target.prompt(params); }
    catch (error) { response = Promise.reject(error); }
    void response.then(response => {
      admit(params.sessionId);
      const userMessageId = (response as { userMessageId?: unknown }).userMessageId;
      send({ kind: 'prompt_result', requestId, ...('_meta' in response ? { _meta: response._meta } : {}),
        ...(typeof userMessageId === 'string' && userMessageId ? { userMessageId } : {}) });
      finish({ kind: 'agent_state', source: 'request', state: 'idle', ...response });
    }, error => {
      // A provider that no longer owns the session never took this request: it is refused, not a turn.
      // Any other failure before output still belongs to the request it ended (it was taken and failed).
      // The host unwinds its tentative activity on the rejected receipt; no turn boundary is reported.
      if (!admitted && providerRejectedMissingSession(error)) {
        session.unadmitted.delete(requestId);
        pending.delete(requestId);
        if (pending.size === 0) { sessions.delete(params.sessionId); tools.delete(params.sessionId); }
        receipt.reject(error);
        return;
      }
      admit(params.sessionId);
      const cause = toSerializedError(error);
      send({ kind: 'prompt_result', requestId, error: cause });
      finish({ kind: 'agent_state', source: 'request', state: 'idle', stopReason: 'error', error: cause });
    });
    return receipt.promise;
  };
}

/**
 * v1 can report request activity, not native acceptance or autonomous foreground work. Its receipt is
 * the provider's first event for that session, or the RPC result; an RPC refused for a session the
 * provider no longer owns, before either, rejects the receipt instead of becoming a turn.
 */
export function createRequestActivity(
  agent: RequestActivityAgent,
  emit: AcpClient['sessionEvent'],
  options: { interruptAtToolBoundary?: boolean } = {},
) {
  const sessions = new Map<string, ActivitySession>();
  const tools = new Map<string, Set<string>>();
  const boundaries = new Map<string, () => void>();
  const admit = (sessionId: string) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    const admitted = [...session.unadmitted.values()];
    session.unadmitted.clear();
    for (const accept of admitted) accept();
  };
  const state: ActivityState = { sessions, tools, boundaries, admit };
  const observe = (sessionId: string, event: ObservedEvent) => observeRequestActivity(state, sessionId, event);
  const api = new Proxy(agent, {
    get(target, property) {
      if (property === 'interruptForMessage') return options.interruptAtToolBoundary
        ? interruptAtBoundary(state, agent, emit) : undefined;
      if (property === 'cancel') return async (params: Parameters<AcpAgentApi['cancel']>[0]) => {
        const session = sessions.get(params.sessionId);
        if (session) session.cancelled = true;
        boundaries.get(params.sessionId)?.();
        boundaries.delete(params.sessionId);
        await target.cancel(params);
      };
      if (property === 'steer' && target.extMethod) return async (params: PromptRequest) => {
        const result = await target.extMethod!('_session/steering', { ...params,
          _meta: { steering: { idleBehavior: 'promptRequired', delivery: 'next' } } });
        if (result.outcome !== 'injected' && result.outcome !== 'promptRequired') throw new Error(`ACP steering returned unsupported outcome '${String(result.outcome)}'`);
        return result.outcome;
      };
      if (property !== 'prompt') {
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return promptWithActivity(target, state, emit);
    },
  }) as unknown as AcpAgentApi;
  return { agent: api, observe };
}
