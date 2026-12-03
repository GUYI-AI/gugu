import type { PromptRequest, PromptResponse } from '@agentclientprotocol/sdk';
import type { AcpAgentApi, AcpClient } from '../../agents/plugins/capabilities/acp';
import type { NormalizedEvent } from '../reducer/normalized-event';
import { toSerializedError } from '@gugu/session-shared';
import { providerRejectedMissingSession } from './missing-session';

export type RequestActivityAgent = Omit<AcpAgentApi, 'prompt'> & {
  prompt(params: PromptRequest): Promise<PromptResponse>;
};

type Idle = Extract<NormalizedEvent, { kind: 'agent_state' }> & { state: 'idle' };
type PendingRequest = { admit?: () => void };
type ActivitySession = {
  requests: Map<string, PendingRequest>;
  tools: Set<string>;
  releaseBoundary?: () => void;
  cancelled?: boolean;
  interrupting?: boolean;
  result?: Idle;
  cancelledResult?: Idle;
};

function admit(session: ActivitySession | undefined) {
  for (const request of session?.requests.values() ?? []) {
    const accept = request.admit;
    delete request.admit;
    accept?.();
  }
}

function releaseBoundary(session: ActivitySession) {
  session.releaseBoundary?.();
  delete session.releaseBoundary;
}

/** A v1 receipt follows the first provider event or RPC result. A missing session before admission rejects the receipt. */
// ACP v1 reports only request activity; this is neither native acceptance nor proof of autonomous foreground work.
export function createRequestActivity(
  agent: RequestActivityAgent, emit: AcpClient['sessionEvent'],
  options: { interruptAtToolBoundary?: boolean } = {},
) {
  const sessions = new Map<string, ActivitySession>();
  const observe = (sessionId: string, event: { kind: string; toolCallId?: string; status?: string | null }) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    admit(session);
    if ((event.kind !== 'tool_call' && event.kind !== 'tool_update') || !event.toolCallId) return;
    if (event.status === 'completed' || event.status === 'failed') session.tools.delete(event.toolCallId);
    else if (event.kind === 'tool_call' || event.status === 'pending' || event.status === 'in_progress') session.tools.add(event.toolCallId);
    if (!session.tools.size) releaseBoundary(session);
  };

  const interrupt = async ({ sessionId }: { sessionId: string }) => {
    const session = sessions.get(sessionId);
    if (!session || session.cancelled || session.interrupting) return;
    session.interrupting = true;
    if (session.tools.size) await new Promise<void>(resolve => { session.releaseBoundary = resolve; });
    const current = sessions.get(sessionId);
    if (current?.cancelled || current !== session) return;
    emit({ sessionId, event: { kind: 'interrupted_for_message' } });
    await agent.cancel({ sessionId });
  };
  const prompt = (params: PromptRequest, dispatch?: Parameters<AcpAgentApi['prompt']>[1]) => {
    const { sessionId } = params;
    const requestId = dispatch?.requestId ?? crypto.randomUUID();
    const session: ActivitySession = sessions.get(sessionId) ?? { requests: new Map(), tools: new Set() };
    sessions.set(sessionId, session);
    const send = (event: NormalizedEvent) => emit({ sessionId, event });
    const request: PendingRequest = {};
    session.requests.set(requestId, request);
    if (session.requests.size === 1) send({ kind: 'agent_state', source: 'request', state: 'running' });
    // Activity starts at dispatch. Only the admission receipt waits for the provider.
    const receipt = Promise.withResolvers<{ status: 'dispatched'; requestId: string }>();
    request.admit = () => receipt.resolve({ status: 'dispatched', requestId });
    const finish = (event: Idle) => {
      if (event.stopReason === 'cancelled') session.cancelledResult = event;
      else session.result = event;
      session.requests.delete(requestId);
      // A cancelled response for one prompt cannot stop another live request.
      if (session.requests.size) return;
      sessions.delete(sessionId);
      releaseBoundary(session);
      send(session.cancelled ? session.cancelledResult ?? event
        : event.stopReason === 'cancelled' ? session.result ?? event : event);
    };

    let response: Promise<PromptResponse>;
    try { response = agent.prompt(params); }
    catch (error) { response = Promise.reject(error); }
    void response.then(result => {
      admit(sessions.get(sessionId));
      const userMessageId = (result as { userMessageId?: unknown }).userMessageId;
      send({ kind: 'prompt_result', requestId, ...('_meta' in result ? { _meta: result._meta } : {}),
        ...(typeof userMessageId === 'string' && userMessageId ? { userMessageId } : {}) });
      finish({ kind: 'agent_state', source: 'request', state: 'idle', ...result });
    }, error => {
      // A provider that no longer owns the session never admitted this request. Reject the tentative activity without creating a turn.
      if (request.admit && providerRejectedMissingSession(error)) {
        session.requests.delete(requestId);
        if (!session.requests.size) sessions.delete(sessionId);
        receipt.reject(error);
        return;
      }
      admit(sessions.get(sessionId));
      const cause = toSerializedError(error);
      send({ kind: 'prompt_result', requestId, error: cause });
      finish({ kind: 'agent_state', source: 'request', state: 'idle', stopReason: 'error', error: cause });
    });
    return receipt.promise;
  };
  const api = new Proxy(agent, {
    get(target, property) {
      if (property === 'prompt') return prompt;
      if (property === 'interruptForMessage') return options.interruptAtToolBoundary ? interrupt : undefined;
      if (property === 'cancel') return async (params: Parameters<AcpAgentApi['cancel']>[0]) => {
        const session = sessions.get(params.sessionId);
        if (session) { session.cancelled = true; releaseBoundary(session); }
        await target.cancel(params);
      };
      if (property === 'steer' && target.extMethod) return async (params: PromptRequest) => {
        const result = await target.extMethod!('_session/steering', { ...params,
          _meta: { steering: { idleBehavior: 'promptRequired', delivery: 'next' } } });
        if (result.outcome !== 'injected' && result.outcome !== 'promptRequired') throw new Error(`ACP steering returned unsupported outcome '${String(result.outcome)}'`);
        return result.outcome;
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as AcpAgentApi;
  return { agent: api, observe };
}
