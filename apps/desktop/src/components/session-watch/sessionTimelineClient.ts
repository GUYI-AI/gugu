import type { SessionpageTimelineClient } from '@/components/session-watch/use-timeline-session'
import * as remote from '@/components/session-watch/sessionpage-rpc'
import { rpcOn, events } from '@/session/renderer/lib/ipc'
import { sessionpageSessionTimelineChannel } from '@/session/shared/core/session-timeline/sessionTimelineEvents'

async function value<T>(result: Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>): Promise<T> {
  const next = await result
  if (!next.ok) throw Object.assign(new Error(next.error.message), { code: next.error.code })
  return next.value
}

// Reuse the existing timeline consumer, including cursor recovery and unsubscribe ownership.
// It never asks for folded pages (`lean`): nothing crosses a link here, so there is nothing to save by leaving out.
const local: SessionpageTimelineClient = {
  pages: { first: 30 },
  keeps: true,
  fetchSnapshot: (_, sessionId, limit) => value(rpcOn(null).sessionTimeline.sessionSnapshot({ conversationId: sessionId, limit, trim: true })),
  fetchAfter: (_, sessionId, cursor) => value(rpcOn(null).sessionTimeline.sessionAfter({ conversationId: sessionId, cursor, trim: true, terminalPatch: true })),
  fetchOlder: (_, sessionId, beforeTurnId, limit) => value(rpcOn(null).sessionTimeline.sessionOlder({ conversationId: sessionId, beforeTurnId, limit, trim: true })),
  subscribeSession: (_, sessionId, subscriptionId, cursor) => value(rpcOn(null).sessionTimeline.sessionSubscribe({ conversationId: sessionId, subscriptionId, cursor, trim: true, terminalPatch: true })),
  unsubscribeSession: (_, subscriptionId) => rpcOn(null).sessionTimeline.sessionUnsubscribe({ subscriptionId }),
  subscribeSessionEvents: (_, id, receive) => events.on(sessionpageSessionTimelineChannel, (event) => receive(event.result), id),
  onLinkChange: () => () => undefined,
  sendSessionText: (_, sessionId, text) => value(rpcOn(null).sessionTimeline.sessionSend({ conversationId: sessionId, text })),
  cancelSessionTurn: (_, sessionId) => value(rpcOn(null).sessionTimeline.sessionCancel({ conversationId: sessionId })),
  respondToSettlement: (_, input) => value(rpcOn(null).sessionTimeline.sessionRespond(input)),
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
    read: (includeOwnModelCatalog?: true) => local
      ? value(rpcOn(null).sessionTimeline.sessionOptions({ conversationId: sessionId, ...(includeOwnModelCatalog ? { includeOwnModelCatalog } : {}) }))
      : remote.fetchSessionOptions(deviceId, sessionId, phoneHost, includeOwnModelCatalog),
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
