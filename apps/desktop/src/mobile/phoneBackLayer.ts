import { createContext, type RefObject } from 'react'

/** What is open over the phone's chat page and closes onto it: a topic's drawer (PhoneChatLayers). */
export interface PhoneBackLayer {
  /** Goes with the back gesture, `dx` px of its way; null: let go short, it settles back. */
  follow(dx: number | null): void
  close(): void
}

/**
 * @@@phone-back-layer - back over an open topic closes its drawer, the next one leaves the page (owner 12-20). One gesture,
 * one owner: the page's motion (phoneChatMotion) asks here first, and moves either the drawer or the page, never both.
 * ❌ Not a layer of ui/sheetStack: a topic is there at rest as part of the page, under what is opened in it, and the
 * page itself still slides in with it.
 */
export const PhoneBackLayerContext = createContext<RefObject<PhoneBackLayer | null> | null>(null)
