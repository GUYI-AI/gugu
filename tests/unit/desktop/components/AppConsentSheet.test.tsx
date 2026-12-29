// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import {
  APP_CONSENT_ANSWER_EVENT,
  APP_CONSENT_EVENT,
  type InstallGrant,
  type AppConsentAnswerDetail,
} from '../../../../apps/desktop/src/session/shared/extensions/host-actions'

vi.mock('../../../../apps/desktop/src/components/chat/DispatchSheet', () => ({ DispatchSheet: () => null }))

import { AppConsentSheet } from '../../../../apps/desktop/src/components/appBundle/AppConsentSheet'

/** The install sheet: one yes or no. Which computers get it is not asked — an install follows the account. */
/** A first install where it lands: every agent there gets it. */
const fresh: InstallGrant = { first: true }
/** Installed there already and narrowed; an agent installs it again for group Ops: that one group is added. */
const forGroup: InstallGrant = { first: false, chat: { id: 'g1', name: 'Ops' } }

let harness: ReturnType<typeof createReactHarness>
let answers: AppConsentAnswerDetail[]
const onAnswer = (event: Event) => answers.push((event as CustomEvent<AppConsentAnswerDetail>).detail)
beforeEach(() => {
  harness = createReactHarness()
  answers = []
  window.addEventListener(APP_CONSENT_ANSWER_EVENT, onAnswer)
})
afterEach(() => {
  window.removeEventListener(APP_CONSENT_ANSWER_EVENT, onAnswer)
  harness.cleanup()
})

async function ask(given: InstallGrant | null = fresh, requestId = 'r1', render = true, requester?: { name: string }) {
  if (render) await harness.render(createNode(AppConsentSheet, {}))
  await act(async () => {
    window.dispatchEvent(new CustomEvent(APP_CONSENT_EVENT, { detail: {
      type: 'ask', requestId, title: `Install ${requestId}?`, description: 'A board.', confirmLabel: 'Install', ...(given ? { given } : {}), ...(requester ? { requester } : {}),
    } }))
  })
}
const q = <T extends Element>(selector: string) => document.querySelector<T>(selector)

describe('the install sheet', () => {
  it('a first install says every agent on a newly installed computer gets it; the yes carries nothing about computers or agents', async () => {
    await ask()
    expect(q('input[type="checkbox"]')).toBeNull()
    expect(q('[data-testid="app-consent-grant"]')!.textContent).not.toMatch(/Ops/)
    await act(async () => { q<HTMLButtonElement>('[data-testid="app-consent-confirm"]')!.click() })
    expect(answers).toEqual([{ requestId: 'r1', outcome: 'confirmed' }])
  })

  it('an install for a group on a narrowed computer says it adds that one group, and nothing else', async () => {
    await ask(forGroup)
    expect(q('[data-testid="app-consent-grant"]')!.textContent).toMatch(/Ops/)
  })

  it('a second ask while the first is open waits its turn: each is answered, ❌ the first left unanswered under it', async () => {
    await ask(fresh, 'r1')
    await ask(fresh, 'r2', false)
    expect(document.body.textContent).toContain('Install r1?')
    await act(async () => { q<HTMLButtonElement>('[data-testid="app-consent-cancel"]')!.click() })
    expect(document.body.textContent).toContain('Install r2?')
    await act(async () => { q<HTMLButtonElement>('[data-testid="app-consent-confirm"]')!.click() })
    expect(answers.map(({ requestId, outcome }) => [requestId, outcome])).toEqual([['r1', 'declined'], ['r2', 'confirmed']])
  })

  it("an agent's ask: the no is 「不安装」, and closing it (Esc) is no answer", async () => {
    await ask(forGroup, 'r1', true, { name: 'Claude 8' })
    expect(q('[data-testid="app-consent-cancel"]')!.textContent).toBe('不安装')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(answers.map(({ outcome }) => outcome)).toEqual(['dismissed'])
  })

  it('an App giving agents no tools says nothing about agents', async () => {
    await ask(null)
    expect(q('[data-testid="app-consent-grant"]')).toBeNull()
  })
})
