/**
 * Which session each agent is, on this computer and on every connected machine. The task page knows (remoteHostsStore
 * publishes it); the chat page reads it (lib/agents/agentSessionsBridge.ts) so a profile card's 「发消息」 opens that session.
 *
 * Two trees in one document, each its own bundle: the chat page never imports the task page's stores (it would get a copy
 * that never starts). A window global plus a window event, so whichever side comes up first still sees the other.
 */
export const AGENT_SESSIONS_BRIDGE_KEY = '__GUGU_AGENT_SESSIONS__' as const;
export const AGENT_SESSIONS_EVENT = 'gugu:agent-sessions' as const;

export type AgentSession = { readonly projectId: string; readonly sessionId: string };

export function publishAgentSessions(sessions: ReadonlyMap<string, AgentSession>): void {
  if (typeof window === 'undefined') return;
  (window as unknown as Record<string, unknown>)[AGENT_SESSIONS_BRIDGE_KEY] = sessions;
  window.dispatchEvent(new Event(AGENT_SESSIONS_EVENT));
}
