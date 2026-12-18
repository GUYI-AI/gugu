import { subscribeSet } from '@gugu/core/shared/subscribeSet';
import type { MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import { rendererLogger } from './log'

const log = rendererLogger('chat/arrivals')
type Listener = (accountId: string, arrivals: readonly MessageArrival[]) => void
const listeners = new Set<Listener>()

/**
 * @@@message-arrivals — every new message my list's channels announce (a group's head, a call or head on my own
 * channel), once its list row is published. What is on screen does not matter: a notification and an App package shared
 * in any chat both start here. Live only: a channel replays nothing, so what arrived while signed out raises nothing.
 */
export function subscribeMessageArrivals(listener: Listener): () => void {
  return subscribeSet(listeners, listener);
}

export function announceMessageArrivals(accountId: string, arrivals: readonly MessageArrival[]): void {
  if (!arrivals.length) return
  for (const listener of listeners) {
    try { listener(accountId, arrivals) } catch (error) { log.error({ error: String(error) }, 'message arrival listener failed') }
  }
}
