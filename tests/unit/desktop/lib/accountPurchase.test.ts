// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn<(name: string, args: object) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>>() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dataClient: { schema: () => ({ rpc }) },
}))

import { publishRendererSession } from '@/lib/sessionPublication'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import '@/lib/billing/purchase'
import { accountCannotPurchase, accountCanPurchase, useAccountCanPurchase } from '@/lib/billing/purchaseFact'
import { translateSessionMessage } from '@renderer/localization/locale-store'

const signIn = (id: string) => publishRendererSession('SIGNED_IN', { user: { id }, access_token: 'purchase-fixture' } as Session)
const answers = (data: unknown) => rpc.mockResolvedValue({ data, error: null })
const upsell = () => translateSessionMessage('composer.platformModelUpgradeTitle')

beforeEach(() => {
  rpc.mockReset()
  publishRendererSession('SIGNED_OUT', null)
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['billing']) })
})

describe('whether the signed-in account is offered a purchase', () => {
  test('nothing is offered before the answer, and the next account is asked for itself', async () => {
    answers(false)
    signIn('organization-account')
    expect(accountCanPurchase()).toBe(false)
    expect(accountCannotPurchase()).toBe(false)
    await vi.waitFor(() => expect(accountCannotPurchase()).toBe(true))
    expect(accountCanPurchase()).toBe(false)
    const refused = upsell()
    expect(billingLinksAvailable()).toBe(false)

    answers(true)
    signIn('personal-account')
    await vi.waitFor(() => expect(accountCanPurchase()).toBe(true))
    expect(accountCannotPurchase()).toBe(false)
    expect(billingLinksAvailable()).toBe(true)
    expect(upsell()).not.toBe(refused)
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['can_purchase', 'can_purchase'])
  })

  test('a backend without the read, or a read that fails, leaves purchases as they were', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'no such function' } })
    signIn('older-backend')
    await vi.waitFor(() => expect(accountCanPurchase()).toBe(true))

    rpc.mockResolvedValue({ data: null, error: { code: '500', message: 'unavailable' } })
    signIn('failing-read')
    await vi.waitFor(() => expect(accountCanPurchase()).toBe(true))
    expect(accountCannotPurchase()).toBe(false)
  })

  test('a surface already drawn redraws when the answer arrives and when the account changes', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div'), root = createRoot(host)
    const Surface = () => createElement('span', null, useAccountCanPurchase() ? 'offered' : 'none')
    const drawn = (text: string) => vi.waitFor(async () => { await act(async () => {}); expect(host.textContent).toBe(text) })

    answers(true)
    signIn('drawn-first')
    await act(async () => root.render(createElement(Surface)))
    await drawn('offered')

    answers(false)
    await act(async () => signIn('organization-account-later'))
    await drawn('none')
    await vi.waitFor(() => expect(accountCannotPurchase()).toBe(true))
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  test('with no account there is nothing to ask', () => {
    expect(accountCanPurchase()).toBe(true)
    expect(rpc).not.toHaveBeenCalled()
  })
})
