import * as sessionpageRpc from './sessionpage-rpc'
import { useTimelineSession, type AgentWatchSession, type FirstPrompt, type SessionpageTimelineClient } from './use-timeline-session'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'
import { sendPhoneSessionText } from '../../mobile/local-agent/phoneSessionSend'
import { MOBILE_RESPONDER_ID } from './responder'

/**
 * A session a phone hosts reads as any other machine's (the one session-host window and its pushes); only what is typed
 * into it goes by the phone's durable send, which keeps it until the host says it was taken.
 */
const phoneHostClient: SessionpageTimelineClient = { ...sessionpageRpc, sendSessionText: (deviceId, sessionId, text) => sendPhoneSessionText(deviceId, sessionId, text) }

/** 手机打开一台在线机器上的一条会话;同步逻辑见 use-timeline-session(与桌面会话页同一份)。 */
export function useAgentWatchSession(
  deviceId: string | null,
  sessionId: string | null,
  enabled: boolean,
  firstPrompt?: FirstPrompt,
  phoneHost = false,
  local = false,
): AgentWatchSession {
  return useTimelineSession(phoneHost ? phoneHostClient : local ? sessionTimelineClient(true) : sessionpageRpc, MOBILE_RESPONDER_ID, deviceId, sessionId, enabled, firstPrompt)
}
