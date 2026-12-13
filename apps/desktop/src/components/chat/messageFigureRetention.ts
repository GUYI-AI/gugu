import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { orderMessages } from '@gugu/core/shared/ui/messageTimeline'
import { HTML_RENDER_RETAIN_ROW } from '@gugu/session-chat-ui/markdown-figures'
import { subscribeMessageGone } from '@/lib/messageGone'
import { messageById } from '@/lib/messages/messageById'
import { rendererLogger } from '@/lib/log'

type Row = { msg: MessageItem }
const EMPTY: ReadonlySet<string> = new Set()

/** Interaction keeps this row in the existing list, never in a detached copy of the iframe or a second history window. */
export function useMessageFigureRows(
  content: RefObject<HTMLDivElement | null>, scope: string, accountId: string | undefined, shown: boolean, current: () => ReadonlyMap<string, Row>,
): ReadonlySet<string> {
  const [held, setHeld] = useState<{ scope: string; ids: ReadonlySet<string> }>()
  if (!shown && held) setHeld(undefined)
  const heldRef = useRef(held)
  heldRef.current = held
  useLayoutEffect(() => {
    const element = content.current
    if (!shown || !element) return
    let active = true
    const change = (id: string, keep: boolean) => {
      if (!active) return
      setHeld(old => {
        const previous = old?.scope === scope ? old.ids : EMPTY
        if (previous.has(id) === keep) return old
        const ids = new Set(previous)
        if (keep) ids.add(id)
        else ids.delete(id)
        return { scope, ids }
      })
    }
    const retain = (event: Event) => {
      const id = (event.target as Element).closest<HTMLElement>('[data-msg-id]')?.dataset.msgId
      if (id && current().has(id)) change(id, true)
    }
    element.addEventListener(HTML_RENDER_RETAIN_ROW, retain)
    const unsubscribe = subscribeMessageGone((chatId, seq, local) => {
      if (local) {
        if (local.accountId === accountId && current().get(local.messageId)?.msg.chat_id === chatId) change(local.messageId, false)
        return
      }
      // A named or unnamed server invalidation is not itself a deletion. Reread just the retained pages in that chat.
      const retained = heldRef.current
      for (const id of retained?.scope === scope ? retained.ids : EMPTY) {
        const msg = current().get(id)?.msg
        if (msg?.chat_id !== chatId || (seq !== undefined && msg.seq !== seq)) continue
        void messageById.reread(id).then(row => {
          if (!row || row.retracted_at) change(id, false)
        }, error => {
          if (active) rendererLogger('chat/html-render').error({ error, messageId: id }, 'Could not revalidate the retained message')
        })
      }
    })
    return () => { active = false; unsubscribe(); element.removeEventListener(HTML_RENDER_RETAIN_ROW, retain) }
  }, [accountId, content, current, scope, shown])
  return shown && held?.scope === scope ? held.ids : EMPTY
}

/** Retain only previously drawn rows whose ids were held, and not a missing row inside the authoritative current range. */
export function holdMessageFigureViews<T extends Row>(
  live: Map<string, T>, previous: ReadonlyMap<string, T>, held: ReadonlySet<string>, messages: readonly MessageItem[],
): Map<string, T> {
  if (!held.size) return live
  const main = messages.filter(msg => msg.seq > 0)
  const first = main[0]?.seq
  const last = main.at(-1)?.seq
  for (const id of held) {
    const msg = previous.get(id)
    if (live.has(id) || !msg || msg.msg.retracted_at || first === undefined || last === undefined) continue
    if (msg.msg.seq > 0 && (msg.msg.seq < first || msg.msg.seq > last)) live.set(id, msg)
  }
  return live
}

/** Keep the old ordering of surviving nodes: a parked row is hidden in its place, not removed and appended. */
export function messageFigureSlots(
  visible: readonly MessageItem[], views: ReadonlyMap<string, Row>, held: ReadonlySet<string>,
): { id: string; parked: boolean }[] {
  if (!held.size) return visible.map(msg => ({ id: msg.id, parked: false }))
  const shown = new Set(visible.map(msg => msg.id))
  const parked = [...held].flatMap(id => { const row = views.get(id); return row && !shown.has(id) && !row.msg.retracted_at ? [row.msg] : [] })
  return (parked.length ? orderMessages([...visible, ...parked]) : visible).map(msg => ({ id: msg.id, parked: !shown.has(msg.id) }))
}
