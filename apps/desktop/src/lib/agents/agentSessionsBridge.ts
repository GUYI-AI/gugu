// Reader side of the agent → session map the task page publishes
// (session/renderer/features/sessions/stores/agent-sessions-bridge.ts). Key and event are type-checked against the writer.
import { subscribeWindowSignal } from '../windowSignal';
import { useSyncExternalStore } from 'react'
import type {
  AGENT_SESSIONS_BRIDGE_KEY as WriterKey,
  AGENT_SESSIONS_EVENT as WriterEvent,
  AgentSession,
} from '@/session/renderer/features/sessions/stores/agent-sessions-bridge'

const BRIDGE_KEY = '__GUGU_AGENT_SESSIONS__' satisfies typeof WriterKey
const EVENT = 'gugu:agent-sessions' satisfies typeof WriterEvent
const NO_SESSIONS: ReadonlyMap<string, AgentSession> = new Map()

function subscribe(listener: () => void): () => void {
  return subscribeWindowSignal(EVENT, listener)
}

/** Bridge absent = the task bundle is not up (or not the desktop): no session known yet. A wrong shape throws. */
function readAgentSessions(): ReadonlyMap<string, AgentSession> {
  const candidate = (window as unknown as Record<string, unknown>)[BRIDGE_KEY]
  if (!candidate) return NO_SESSIONS
  if (!(candidate instanceof Map)) throw new Error('agent sessions bridge is present but malformed')
  return candidate as ReadonlyMap<string, AgentSession>
}

/** Every agent's session this computer knows, for a reader that asks about many agents. */
export function useAgentSessions(): ReadonlyMap<string, AgentSession> {
  return useSyncExternalStore(subscribe, readAgentSessions, () => NO_SESSIONS)
}

/** This agent's session on some machine; none (or the bridge not up yet) = undefined. */
export function useAgentSession(agentUserId: string | null): AgentSession | undefined {
  const sessions = useAgentSessions()
  return agentUserId ? sessions.get(agentUserId) : undefined
}
