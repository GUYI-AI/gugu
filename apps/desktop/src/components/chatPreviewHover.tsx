import { Suspense, lazy, useId, useRef, type PointerEvent } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useRowHoverCardOpen, useRowHoverCardTrigger, type RowHoverCardController } from './ui/rowHoverCardController'

// Loaded on the first hover: the card draws messages (MessageBody), whose module graph a row or a link does not otherwise need.
const ChatPreviewCard = lazy(() => import('./ChatPreviewCard').then((module) => ({ default: module.ChatPreviewCard })))

/**
 * Pointing at something that names a chat the reader is in (a topic row, a chat link) opens that chat's preview card
 * beside it, with the list's row hover card timing. `chat` undefined: nothing to preview, the pointer does nothing.
 * Spread `hover` on the element and render `card` beside it, not inside: a press in the card would otherwise bubble
 * (through the portal) into the element's handlers.
 */
export function useChatPreviewHover(controller: RowHoverCardController, chat: ChatItem | undefined, side?: 'right' | 'bottom') {
  const key = useId()
  const anchor = useRef<Element | null>(null)
  const { dismiss, onPointerEnter, ...trigger } = useRowHoverCardTrigger(controller, key, chat !== undefined)
  const open = useRowHoverCardOpen(controller, key) && chat !== undefined
  const hover = {
    ...trigger,
    onPointerEnter: (event: PointerEvent<Element>) => {
      // Drawn on a card of this list (a link in a preview), it does not swap that card for its own: it would unmount itself.
      if (event.currentTarget.closest(`[data-row-hover-card="${controller.list}"]`)) return
      anchor.current = event.currentTarget
      onPointerEnter(event)
    },
  }
  const card = open
    ? <Suspense fallback={null}><ChatPreviewCard card={controller} rowKey={key} anchor={() => anchor.current} chat={chat} side={side} /></Suspense>
    : null
  return { hover, dismiss, card }
}
