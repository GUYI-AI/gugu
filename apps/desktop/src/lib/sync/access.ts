/**
 * @@@cache-fate - whether a conversation's stored messages stay once it is out of my list. They follow whether I may still
 * read it, which is not whether it is listed: a closed direct chat or an archived group is out of the list and readable.
 *
 * The answer comes from the table alone, so the order in which the events arrived does not matter; `ask` names the one
 * read that settles it.
 */
import type { Conversation } from '@gugu/core/shared/chat-list/conversation'

type Fate =
  | { keep: true } | { keep: false }
  /** chat.is_member(id): leaving deletes the seat; an archived or closed conversation keeps it. */
  | { ask: 'seat'; id: string }
  /** my_list([id]): was the topic's group archived along with it? */
  | { ask: 'row'; id: string }
  /** list_topics_of_chat(id): the topics of a listed group that still exist, with a seat of mine or without. */
  | { ask: 'topics'; id: string }

const KEEP: Fate = { keep: true }
const DROP: Fate = { keep: false }

export function cacheFate(c: Conversation, get: (id: string) => Conversation | undefined): Fate {
  if (!c.listed || c.listed.out === null) return KEEP
  const { out, at } = c.listed
  const asked = c.readable && c.readable.at >= at ? c.readable.value ? KEEP : DROP : null
  if (c.chat?.value.kind !== 'topic' || !c.chat.value.source_chat_id) {
    if (out === 'unlisted') return asked ?? { ask: 'seat', id: c.id }
    return out === 'left' || out === 'removed' ? DROP : KEEP
  }
  // A topic is read by its group's people, with a seat in it or without. Archiving a topic deletes it; archiving the
  // group only puts both away.
  const group = c.chat.value.source_chat_id, source = get(group)
  if (source?.listed && source.listed.out !== null) return cacheFate(source, get)
  if (out === 'archived') return source && source.readAt >= at ? DROP : { ask: 'row', id: group }
  return asked ?? { ask: 'topics', id: group }
}
