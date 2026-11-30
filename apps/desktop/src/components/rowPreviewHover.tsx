import { Suspense, useId, useRef, type PointerEvent, type ReactNode } from 'react'
import { useRowHoverCardOpen, useRowHoverCardTrigger, type RowHoverCardController } from './ui/rowHoverCardController'

/** What a preview card is drawn with: the list's card, this element's key on it, the element to sit beside, what it previews. */
export type RowPreview<T> = { card: RowHoverCardController; rowKey: string; anchor: () => Element | null; subject: T }

/**
 * Pointing at something that names a thing with a preview (a topic row, a chat link, a session link) opens that thing's
 * card beside it, with the list's row hover card timing. `subject` undefined: nothing to preview, the pointer does nothing.
 * Spread `hover` on the element and render `card` beside it, not inside: a press in the card would otherwise bubble
 * (through the portal) into the element's handlers. `draw` may be a lazy component: the card waits for it, not the element.
 */
export function useRowPreviewHover<T>(controller: RowHoverCardController, subject: T | undefined, draw: (preview: RowPreview<T>) => ReactNode) {
  const key = useId()
  const anchor = useRef<Element | null>(null)
  const { dismiss, onPointerEnter, ...trigger } = useRowHoverCardTrigger(controller, key, subject !== undefined)
  const open = useRowHoverCardOpen(controller, key) && subject !== undefined
  const hover = {
    ...trigger,
    onPointerEnter: (event: PointerEvent<Element>) => {
      anchor.current = event.currentTarget
      onPointerEnter(event)
    },
  }
  const card = open ? <Suspense fallback={null}>{draw({ card: controller, rowKey: key, anchor: () => anchor.current, subject })}</Suspense> : null
  return { hover, dismiss, card }
}
