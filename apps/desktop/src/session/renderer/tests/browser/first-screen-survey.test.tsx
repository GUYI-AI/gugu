import { FirstScreenSurvey } from '@renderer/features/sessions/first-screen/first-screen-survey'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import '@/styles/tokens.css'

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const consent = { context: 'anonymous', eligible: true, decision: 'allowed' }
const report = vi.fn()
let configured = false
vi.mock('@/lib/diagnostics/productEvents', () => ({ productEventReporter: () => report, hasProductEventReceiver: () => configured }))
vi.mock('@/lib/diagnostics/errorSummaryConsent', () => ({ useErrorSummaryConsent: () => consent }))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }))

it('keeps the questionnaire voluntary and discards unsent selections on skip, opt-out and account change', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = async () => act(async () => root.render(<FirstScreenSurvey />))
  const button = (name: string) => Array.from(document.querySelectorAll('button')).find(item => item.textContent === 'survey.' + name)!
  async function click(name: string) {
    await vi.waitFor(() => expect(button(name), name + ' missing on ' + consent.context).toBeDefined())
    await act(async () => button(name).click())
  }
  try {
    await render()
    expect(host.childElementCount).toBe(0)
    consent.context = 'a'
    await render()
    expect(host.childElementCount).toBe(0)
    configured = true
    await render()
    await click('title')
    await click('student')
    await click('skip')
    expect(report).not.toHaveBeenCalled()
    consent.context = 'b'
    await render()
    await click('title')
    await click('search')
    consent.decision = 'denied'
    await render()
    expect(host.childElementCount).toBe(0)
    consent.decision = 'allowed'
    await render()
    await click('title')
    await click('writing')
    consent.context = 'c'
    await render()
    await click('title')
    expect(button('send').disabled).toBe(true)
    await click('friend')
    await click('friend')
    expect(button('send').disabled).toBe(true)
    await click('social')
    await click('send')
    expect(report).toHaveBeenCalledExactlyOnceWith({ event: 'onboarding_answers', discovery: 'social' })
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
