// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { useSignInResult, useStepTracker } from '../../../../apps/desktop/src/lib/diagnostics/useProductEvents'

const eventSend = vi.fn()
const previous = window.electronAPI
beforeEach(() => { window.electronAPI = { eventSend } as never })
afterEach(() => { window.electronAPI = previous; vi.clearAllMocks() })
const events = () => eventSend.mock.calls.map(([, event]) => event as Record<string, unknown>)
const moves = () => events().map(event => `${String(event.step)}:${String(event.action)}`)

function Steps({ step }: { step: string | null }) { useStepTracker('any_flow', step); return null }
let signedIn: () => void
function SignIn({ engine = 'codex', attempt = 0, failure = null }: { engine?: string | null; attempt?: number; failure?: string | null }) {
  signedIn = useSignInResult(engine, attempt, failure)
  return null
}

describe('onboarding steps', () => {
  it('tells entering and leaving, whatever the steps are called, and going back from going on', async () => {
    const harness = createReactHarness()
    try {
      for (const step of ['one', 'one', 'two', null, 'one', 'two', 'three']) await harness.render(createNode(Steps, { step }))
      expect(moves()).toEqual(['one:entered', 'one:completed', 'two:entered', 'two:back', 'one:entered', 'one:completed', 'two:entered', 'two:completed', 'three:entered'])
      expect(events()[1]).toMatchObject({ event: 'onboarding_step', flow: 'any_flow', duration_ms: expect.any(Number) })
    } finally { harness.cleanup() }
  })
})

describe('engine sign-in', () => {
  it('tells one result per attempt', async () => {
    const harness = createReactHarness()
    await harness.render(createNode(SignIn, {}))
    await harness.render(createNode(SignIn, { failure: 'exited' }))
    await harness.render(createNode(SignIn, { attempt: 1, failure: 'exited' }))
    await harness.render(createNode(SignIn, { attempt: 1 }))
    act(() => signedIn())
    harness.cleanup()
    expect(events().map(event => [event.result, event.reason])).toEqual([['failed', 'exited'], ['ok', undefined]])
  })

  it('is cancelled when it is closed without a result, and silent for another machine', async () => {
    const harness = createReactHarness()
    await harness.render(createNode(SignIn, {}))
    harness.cleanup()
    expect(events().map(event => event.result)).toEqual(['cancelled'])
    eventSend.mockClear()
    const other = createReactHarness()
    await other.render(createNode(SignIn, { engine: null }))
    other.cleanup()
    expect(eventSend).not.toHaveBeenCalled()
  })
})
