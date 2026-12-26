import { useTimelineSession, type AgentWatchSession, type FirstPrompt } from './use-timeline-session'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'
import { MOBILE_RESPONDER_ID } from './responder'

/** 手机打开一台在线机器上的一条会话;同步逻辑见 use-timeline-session(与桌面会话页同一份)。 */
export function useAgentWatchSession(
  deviceId: string | null,
  sessionId: string | null,
  enabled: boolean,
  firstPrompt?: FirstPrompt,
  local = false,
): AgentWatchSession {
  return useTimelineSession(sessionTimelineClient(local), MOBILE_RESPONDER_ID, deviceId, sessionId, enabled, firstPrompt)
}
