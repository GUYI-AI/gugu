import { requests } from '@/lib/connection/clock'
import type { ConversationConnection } from '@/lib/conversationChannel'

/** Joined already. The open result and the event are released separately by the test. */
export function joinedChat(events: Map<string, (payload: unknown) => void>): ConversationConnection {
  return {
    clock: requests, link: { breaks: () => 0, onLook: () => () => {} },
    stands: () => true, onSettled: () => () => {},
    listen(topic, _, receive) {
      const key = topic + '|message'
      events.set(key, payload => receive(payload, 'message'))
      return () => { events.delete(key) }
    },
  }
}
