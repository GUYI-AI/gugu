import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ updateUser: vi.fn() }))
vi.mock('../supabase', () => ({ supabase: { auth } }))

import { CN_CONSENT_VERSION, cnConsentAccepted, cnConsentChecked, recordCnConsent, setCnConsentChecked } from './cnConsent'

let accounts = 0
const account = (metadata: Record<string, unknown> = {}) => ({ id: `account-${++accounts}`, user_metadata: metadata })

describe('China edition agreement', () => {
  beforeEach(() => {
    setCnConsentChecked(false)
    auth.updateUser.mockReset().mockResolvedValue({ error: null })
  })

  it('writes the tick to the account once and leaves the box unticked', async () => {
    setCnConsentChecked(true)
    await recordCnConsent(account())
    expect(auth.updateUser).toHaveBeenCalledWith({ data: { cn_consent: { version: CN_CONSENT_VERSION, accepted_at: expect.any(String) } } })
    expect(cnConsentChecked()).toBe(false)
    await recordCnConsent(account())
    expect(auth.updateUser).toHaveBeenCalledTimes(1)
  })

  it('writes nothing without a tick or for an account that agreed already', async () => {
    await recordCnConsent(account())
    setCnConsentChecked(true)
    await recordCnConsent(account({ cn_consent: { version: CN_CONSENT_VERSION } }))
    expect(auth.updateUser).not.toHaveBeenCalled()
    expect(cnConsentChecked()).toBe(false)
  })

  it('takes the tick at once: a failed write leaves nothing for the next account to pick up', async () => {
    setCnConsentChecked(true)
    auth.updateUser.mockResolvedValue({ error: new Error('offline') })
    const first = recordCnConsent(account())
    expect(cnConsentChecked()).toBe(false)
    await expect(first).rejects.toThrow('offline')
    await recordCnConsent(account())
    expect(auth.updateUser).toHaveBeenCalledTimes(1)
  })

  it('asks again when the version moved on', () => {
    expect(cnConsentAccepted({ user_metadata: { cn_consent: { version: CN_CONSENT_VERSION } } })).toBe(true)
    expect(cnConsentAccepted({ user_metadata: { cn_consent: { version: 'cn-0' } } })).toBe(false)
    expect(cnConsentAccepted({ user_metadata: {} })).toBe(false)
  })
})
