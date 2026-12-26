// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { act, renderHook, waitFor } from '@testing-library/react'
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
import { billingLinksAvailable } from '@/lib/session/appLinks'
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
    expect(billingLinksAvailable()).toBe(false)

    answers(true)
    signIn('personal-account')
    await vi.waitFor(() => expect(accountCanPurchase()).toBe(true))
    expect(accountCannotPurchase()).toBe(false)
    expect(billingLinksAvailable()).toBe(true)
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
    answers(true)
    signIn('drawn-first')
    const surface = renderHook(() => useAccountCanPurchase())
    expect(surface.result.current).toBe(false)
    await waitFor(() => expect(surface.result.current).toBe(true))

    answers(false)
    act(() => signIn('organization-account-later'))
    await waitFor(() => expect(accountCannotPurchase()).toBe(true))
    expect(surface.result.current).toBe(false)
    surface.unmount()
  })

  test('with no account there is nothing to ask', () => {
    expect(accountCanPurchase()).toBe(true)
    expect(rpc).not.toHaveBeenCalled()
  })
})
