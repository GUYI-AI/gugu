import type { SessionpageRecordStatusEvent, SessionpageSessionEvent, TimelineSourceWindow, TimelineWindowQuery } from '@gugu/session-core/session-record/contract'
import { onMachineEvent, rpcOn } from '@/session/renderer/lib/ipc'
import { machineLinkState, onMachineReconnected, subscribeMachineLink } from '@/session/renderer/lib/machine-clients'
import { sessionpageRecordStatusChannel, sessionpageSessionTimelineChannel } from '@/session/shared/core/session-timeline/sessionTimelineEvents'
import { FOLDED } from './folded-pages'
import type { TimelineStreamClient } from './session-stream'

export async function value<T>(result: Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>): Promise<T> {
  const next = await result
  if (!next.ok) throw Object.assign(new Error(next.error.message), { code: next.error.code })
  return next.value
}

/**
 * A host's session timelines as the session stream reads them: this computer's host (`null`) or another machine's,
 * through this window's line to it (`rpcOn`). Everything that differs between the two is said here, as properties of
 * the line: a page that crosses a link comes trimmed and folded (`transport-trim`, `folded-pages`) and a copy of it is
 * kept for the next visit; a page of this computer comes whole and is read again.
 */
export function hostTimeline(machine: string | null): TimelineStreamClient & {
  fetchWindow(conversationId: string, query: TimelineWindowQuery): Promise<TimelineSourceWindow | null>
} {
  const host = rpcOn(machine).sessionTimeline
  const wire = machine === null ? {} : { trim: true as const }
  return {
    pages: machine === null ? { first: 50, older: 100 } : { older: 100, lean: FOLDED },
    keeps: machine !== null,
    fetchWindow: (conversationId, query) => value(host.sessionWindow({ conversationId, query, ...wire })),
    fetchSnapshot: (_device, conversationId, limit, lean) => value(host.sessionSnapshot({ conversationId, limit, ...wire, lean })),
    fetchOlder: (_device, conversationId, beforeTurnId, limit, lean, until) => value(host.sessionOlder({ conversationId, beforeTurnId, limit, ...wire, lean, until })),
    fetchAfter: (_device, conversationId, cursor, lean) => value(host.sessionAfter({ conversationId, cursor, ...wire, terminalPatch: true, lean })),
    subscribeSession: (_device, conversationId, subscriptionId, cursor, lean) =>
      value(host.sessionSubscribe({ conversationId, subscriptionId, cursor, ...wire, terminalPatch: true, lean })),
    unsubscribeSession: (_device, subscriptionId) => host.sessionUnsubscribe({ subscriptionId }),
    subscribeSessionEvents: (_device, id, receive) => onMachineEvent<SessionpageSessionEvent>(machine,
      { name: `${sessionpageSessionTimelineChannel.name}.${id}` }, (event) => receive(event.result)),
    // The host ends a subscription that cannot go on (a record never written, its watch failed) and says why.
    subscribeSessionErrors: (_device, id, failed) => onMachineEvent<SessionpageRecordStatusEvent>(machine,
      { name: `${sessionpageRecordStatusChannel.name}.${id}` }, (event) => {
        if (event.error) failed(Object.assign(new Error(event.error.message), { code: event.error.code }))
      }),
    // Open again = that machine dropped this window's subscriptions with the old line: the stream subscribes again.
    // A handoff (the tunnel coming up after the cloud) replaces the window too, though the line never reads as down:
    // the new window is a reconnect (`onMachineReconnected`), ❌ only a change of `machineLinkState`.
    onLinkChange: (_device, changed) => {
      if (machine === null) return () => undefined
      let open = machineLinkState(machine) === 'open'
      const stopLost = subscribeMachineLink(machine, () => {
        const now = machineLinkState(machine) === 'open'
        if (now === open) return
        open = now
        if (!now) changed(false)
      })
      const stopBack = onMachineReconnected(machine, () => {
        open = true
        changed(true)
      })
      return () => {
        stopLost()
        stopBack()
      }
    },
  }
}
