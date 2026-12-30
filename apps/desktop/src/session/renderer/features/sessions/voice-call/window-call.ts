import type { ComponentProps } from 'react'
import type { VoiceCallToolbar } from './voice-call-toolbar'

type Controls = Omit<ComponentProps<typeof VoiceCallToolbar>, 'agentId' | 'agentName' | 'startedAt' | 'settings'>
export type WindowCall = {
  sessionId: string
  agentId: string | null
  agentName: string
  returnToSession: () => void
  close: () => void
  startedAt: number | null
  controls: Controls
}

let current: WindowCall | null = null
const visibleEntries = new Set<{ sessionId: string }>()
const listeners = new Set<() => void>()
function notify() { for (const listener of listeners) listener() }

export const windowCall = {
  get: () => current,
  isCallVisible: () => [...visibleEntries].some(entry => entry.sessionId === current?.sessionId),
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  start(call: WindowCall) {
    if (current) return false
    current = call
    notify()
    return true
  },
  update(call: WindowCall, controls: Partial<Controls>, startedAt?: number) {
    if (current?.close !== call.close) return
    current = { ...current, startedAt: startedAt ?? current.startedAt, controls: { ...current.controls, ...controls } }
    notify()
  },
  finish(call: WindowCall) {
    if (current?.close !== call.close) return
    current = null
    notify()
  },
  showEntry(sessionId: string) {
    const entry = { sessionId }
    visibleEntries.add(entry)
    notify()
    return () => {
      if (visibleEntries.delete(entry)) notify()
    }
  },
}
