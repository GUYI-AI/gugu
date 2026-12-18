import type { SessionpageSessionOptionsRequest } from '@gugu/session-core/session-record/contract'
import type { SessionpageTimelineClient } from '@/components/session-watch/use-timeline-session'
import * as remote from '@/components/session-watch/sessionpage-rpc'
import { rpcOn } from '@/session/renderer/lib/ipc'
import { hostTimeline, value } from './host-timeline'

// A session of this computer through the timeline consumer every page shares, cursor recovery and unsubscribe
// ownership included. Its pages are the ones the session's own page reads (`hostTimeline`).
const local: SessionpageTimelineClient = {
  ...hostTimeline(null),
  sendSessionText: (_, sessionId, text) => value(rpcOn(null).sessionTimeline.sessionSend({ conversationId: sessionId, text })),
  cancelSessionTurn: (_, sessionId) => value(rpcOn(null).sessionTimeline.sessionCancel({ conversationId: sessionId })),
  // The one call for every machine, this one included: the card names the machine and `respondToSettlement` picks the pipe.
  respondToSettlement: (deviceId, input) => remote.respondToSettlement(deviceId, input),
  fetchBackgroundTasks: (_, sessionId) => value(rpcOn(null).sessionTimeline.sessionBackgroundTasks({ conversationId: sessionId })),
  stopBackgroundTask: (_, sessionId, stopId) => value(rpcOn(null).sessionTimeline.sessionStopBackgroundTask({ conversationId: sessionId, stopId })),
}

export function sessionTimelineClient(isLocal: boolean): SessionpageTimelineClient {
  return isLocal ? local : remote
}

export async function changeConversationQueue(local: boolean, deviceId: string, conversationId: string, action: import('@gugu/session-core/session-record/contract').SessionpageQueueAction, phoneHost = false): Promise<null> {
  return local ? value(rpcOn(null).sessionTimeline.sessionQueue({ conversationId, action })) : remote.changeSessionQueue(deviceId, conversationId, action, phoneHost)
}

export function conversationOptionClient(target: { deviceId: string; sessionId: string; local: boolean; phoneHost?: boolean }) {
  const { deviceId, sessionId, local, phoneHost } = target
  return {
    read: (options?: Omit<SessionpageSessionOptionsRequest, 'conversationId'>) => local
      ? value(rpcOn(null).sessionTimeline.sessionOptions({ conversationId: sessionId, ...options }))
      : remote.fetchSessionOptions(deviceId, sessionId, phoneHost, options),
    set: (dimension: import('@gugu/session-core/session-record/contract').SessionOptionDimension, next: string) => {
      const input = { conversationId: sessionId, dimension, value: next }
      return local ? value(rpcOn(null).sessionTimeline.sessionSetOption(input)) : remote.setSessionOption(deviceId, input, phoneHost)
    },
    reload: (next: { modelId: string; source: 'platform' | 'own' }) => {
      const input = { conversationId: sessionId, model: next.modelId, modelSource: next.source }
      return local ? value(rpcOn(null).sessionTimeline.sessionReloadModel(input)) : remote.reloadSessionModel(deviceId, input, phoneHost)
    },
  }
}

export function readConversationFile(local: boolean, deviceId: string, input: import('@gugu/session-core/session-record/contract').SessionpageOpenedFileReadRequest) {
  return local ? value(rpcOn(null).sessionTimeline.sessionOpenedFileRead(input)) : remote.readOpenedFileChunk(deviceId, input)
}
