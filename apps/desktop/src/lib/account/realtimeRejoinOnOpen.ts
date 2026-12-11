import type { RealtimeClient } from '@supabase/supabase-js'

/**
 * @@@rejoin-on-open — a new connection starts with no channel joined on it, so a channel that still reads "joined" when a
 * connection opens was joined on one that is gone, and is marked errored here so the opening connection rejoins it.
 * Phoenix errors the channels only from the old connection's close event, and its teardown (the reconnect on resume,
 * phoenix's own visibility reconnect, restartRealtimeSocket) stops waiting for that close after ~1.5 s and drops the handler. On a
 * dead link (a phone resumed from the background) the close came later: the channels stayed "joined", the new socket sent
 * no phx_join, and nothing arrived until a reload. Runs before the channels' own open handlers, which rejoin errored ones.
 */
export function rejoinStaleChannelsOnOpen(realtime: RealtimeClient): void {
  realtime.stateChangeCallbacks.open.unshift(['gugu-rejoin-on-open', () => {
    for (const channel of realtime.getChannels()) {
      if (channel.state === 'joined') channel.state = 'errored'
    }
  }])
}
