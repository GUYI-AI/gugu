/**
 * @@@topic-lines — a group's topic list follows the group's head channel, the one every member is always on (delivery
 * contract §3, owner of the list: useTopicsOfChat). What a head event means for one topic's line:
 * - `message`: a new public message in it, which every reader of the list sees, so each reader's own count moves by one;
 * - `row`: the topic itself changed (made, renamed, archived, a message deleted or recalled, a seat): read that one again;
 * - `all`: the group's head channel had a gap or was subscribed again: read the whole list again (the list rows' rule).
 */
export type TopicLineChange =
  | { kind: 'message'; topicId: string; messageId: string; createdAt: string }
  | { kind: 'row'; topicId: string }
  | { kind: 'all' }

type Listener = (viewerId: string, groupId: string, change: TopicLineChange) => void
const listeners = new Set<Listener>()

export function subscribeTopicLineChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function announceTopicLineChange(viewerId: string, groupId: string, change: TopicLineChange): void {
  for (const listener of listeners) listener(viewerId, groupId, change)
}
