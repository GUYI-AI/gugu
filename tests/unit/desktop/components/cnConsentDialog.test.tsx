// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { User } from '@supabase/supabase-js'

const auth = vi.hoisted(() => ({ updateUser: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ supabase: { auth } }))

import { CnConsentDialog } from '../../../../apps/desktop/src/components/CnConsentDialog'
import { CN_CONSENT_VERSION, cnConsentChecked, setCnConsentChecked } from '../../../../apps/desktop/src/lib/account/cnConsent'
import { createReactHarness } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined; auth.updateUser.mockReset() })

const person = (id: string, metadata: Record<string, unknown> = {}) => ({ id, user_metadata: metadata }) as unknown as User
const dialog = () => document.querySelector('[data-testid="cn-consent-dialog"]')
const box = () => document.querySelector<HTMLInputElement>('[data-testid="cn-agree-check"]')!
const button = (type: 'button' | 'submit') => dialog()!.querySelector<HTMLButtonElement>(`[data-slot="dialog-footer"] button[type="${type}"]`)!
const click = (element: HTMLElement) => act(async () => { element.click() })

async function show(user: User, onSignOut = vi.fn()) {
  harness = createReactHarness()
  await harness.render(createElement(CnConsentDialog, { user, onSignOut }))
  return onSignOut
}

describe('China edition: asking someone already signed in', () => {
  it('asks an account that has not agreed, and writes the tick to it', async () => {
    // A tick left on another page is not found here.
    setCnConsentChecked(true)
    auth.updateUser.mockResolvedValue({ error: null })
    await show(person('a'))
    expect(box().checked).toBe(false)
    expect(button('submit').disabled).toBe(true)
    await click(box())
    await click(button('submit'))
    expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith({ data: { cn_consent: { version: CN_CONSENT_VERSION, accepted_at: expect.any(String) } } })
    expect(dialog()).toBeNull()
  })

  it('stays up and says so when the agreement is not saved', async () => {
    auth.updateUser.mockResolvedValue({ error: new Error('offline') })
    await show(person('b'))
    await click(box())
    await click(button('submit'))
    expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull()
    expect(box().checked).toBe(true)
    expect(button('submit').disabled).toBe(false)
  })

  it('asks nothing of an account that agreed to this version', async () => {
    await show(person('c', { cn_consent: { version: CN_CONSENT_VERSION } }))
    expect(dialog()).toBeNull()
  })

  it('signing out is the other way out, and leaves nothing ticked for the next person', async () => {
    const onSignOut = await show(person('d'))
    await click(box())
    await click(button('button'))
    expect(onSignOut).toHaveBeenCalledOnce()
    harness!.cleanup()
    harness = undefined
    expect(cnConsentChecked()).toBe(false)
  })
})
