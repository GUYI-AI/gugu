import { useSyncExternalStore } from 'react'

export type PauseAction = { agentId: string; paused: boolean; busy: boolean; change: () => void }
type Slot = { agentId: string; header: HTMLElement; setPause: (action: PauseAction | null) => void }
let slots: Slot[] = []
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function useAgentDetailsSlots() {
  return useSyncExternalStore(subscribe, () => slots)
}
export function mountAgentDetails(slot: Slot) {
  slots = [...slots, slot]
  listeners.forEach(notify => notify())
  return () => {
    slots = slots.filter(entry => entry !== slot)
    listeners.forEach(notify => notify())
  }
}
