import type { ComponentProps } from 'react'
import type { VoiceCallToolbar } from './voice-call-toolbar'

type Controls = ComponentProps<typeof VoiceCallToolbar>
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
let visibleEntry: { sessionId: string; token: object } | null = null
const listeners = new Set<() => void>()
function notify() { for (const listener of listeners) listener() }

export const windowCall = {
  get: () => current,
  visibleSession: () => visibleEntry?.sessionId ?? null,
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
    const token = {}
    visibleEntry = { sessionId, token }
    notify()
    return () => {
      if (visibleEntry?.token !== token) return
      visibleEntry = null
      notify()
    }
  },
}
