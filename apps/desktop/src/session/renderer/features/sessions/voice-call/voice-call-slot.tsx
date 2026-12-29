import { useCallback, useSyncExternalStore } from 'react'
import { installShellSlots, readShellSlots } from '@/lib/shellSlots'

installShellSlots()

const slotKey = (sessionId: string) => `voice-call:${sessionId}`
const subscribe = (listener: () => void) => readShellSlots()?.subscribeSlots(listener) ?? (() => undefined)

/** Where the header of a conversation holds its call button: the call lives with the conversation below, which draws it here. */
export function VoiceCallSlot({ sessionId }: { sessionId: string }) {
  const place = useCallback((element: HTMLSpanElement | null) => {
    if (!element) return
    const slots = readShellSlots()
    slots?.setSlot(slotKey(sessionId), element)
    return () => { if (slots?.getSlots().get(slotKey(sessionId)) === element) slots.setSlot(slotKey(sessionId), null) }
  }, [sessionId])
  return <span ref={place} className="inline-flex empty:hidden" />
}

export function useVoiceCallSlot(sessionId: string) {
  return useSyncExternalStore(subscribe, () => readShellSlots()?.getSlots().get(slotKey(sessionId)))
}
