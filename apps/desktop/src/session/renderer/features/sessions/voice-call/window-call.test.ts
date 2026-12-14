import { expect, it, vi } from 'vitest'
import { windowCall, type WindowCall } from './window-call'

function callFor(sessionId: string): WindowCall {
  return {
    sessionId, agentId: null, agentName: sessionId, startedAt: null,
    returnToSession: vi.fn(), close: vi.fn(),
    controls: {
      connecting: true, muted: false, level: 0, activeDual: true, preferences: { speaker: 'default', rate: 0 },
      onMode: vi.fn(), onMute: vi.fn(), onEnd: vi.fn(), onPreferences: vi.fn(), onPreview: () => false,
    },
  }
}

it('keeps the original call and timer when the visible conversation changes', () => {
  const original = callFor('original')
  expect(windowCall.start(original)).toBe(true)
  const hideOriginal = windowCall.showEntry('original')
  const hideOther = windowCall.showEntry('other')
  try {
    expect(windowCall.isCallVisible()).toBe(true)
    hideOriginal()
    expect(windowCall.isCallVisible()).toBe(false)
    expect(windowCall.start(callFor('other'))).toBe(false)
    expect(original.close).not.toHaveBeenCalled()
    windowCall.update(original, { connecting: false }, 1234)
    windowCall.update(original, { muted: true })
    expect(windowCall.get()).toMatchObject({ sessionId: 'original', startedAt: 1234, controls: { muted: true } })
    windowCall.get()?.returnToSession()
    expect(original.returnToSession).toHaveBeenCalledOnce()
  } finally {
    hideOther()
    windowCall.finish(original)
  }
})
