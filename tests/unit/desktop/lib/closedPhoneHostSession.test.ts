import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const native = vi.hoisted(() => ({ authSession: vi.fn(), stopHost: vi.fn(async () => {}), platform: 'android' }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => native.platform, isPluginAvailable: () => true }, registerPlugin: () => native }))
import { phoneHostRefreshSession, phoneHostSessionForHandoff, forgetClosedPhoneHostSession, phoneHostRestoreSession, releasePhoneHost } from '../../../../apps/desktop/src/lib/phoneHostAuth'
import { publishRendererSession } from '../../../../apps/desktop/src/lib/sessionPublication'

afterEach(() => { native.authSession.mockReset(); native.stopHost.mockClear(); native.platform = 'android'; publishRendererSession('TEST_CLEANUP', null) })

describe('closed phone owner handoff isolation', () => {
  it('forgets only closed A memory while preserving B rotated handoff credentials', async () => {
    const b = { access_token: 'b0', refresh_token: 'br0', user: { id: crypto.randomUUID() } } as Session
    const rotated = { ...b, access_token: 'b1', refresh_token: 'br1' }
    publishRendererSession('TEST_SIGN_IN', b)
    try {
      native.authSession.mockResolvedValueOnce({ available: true, session: rotated })
      await phoneHostRefreshSession(b.refresh_token, vi.fn())
      forgetClosedPhoneHostSession(crypto.randomUUID())
      expect(phoneHostSessionForHandoff(b)).toEqual(rotated)
    } finally { publishRendererSession('TEST_CLEANUP', null) }
  })
  it('a late original-owner refresh cannot make a deleted owner eligible for handoff again', async () => {
    const a = { access_token: 'a0', refresh_token: 'ar0', user: { id: crypto.randomUUID() } } as Session
    let finish!: (value: unknown) => void
    native.authSession.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    publishRendererSession('TEST_SIGN_IN', a)
    try {
      const pending = phoneHostRefreshSession(a.refresh_token, vi.fn())
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      forgetClosedPhoneHostSession(a.user.id)
      finish({ available: true, session: { ...a, refresh_token: 'late-a1' } })
      await pending
      expect(() => phoneHostSessionForHandoff(a)).toThrow(expect.objectContaining({ code: 'closure_recovery_required' }))
    } finally { publishRendererSession('TEST_CLEANUP', null) }
  })
})

describe('a switch between signed-in accounts and the phone agent host', () => {
  const signedIn = (id: string) => ({ access_token: `access-${id}`, refresh_token: `refresh-${id}`, user: { id } }) as Session

  it('takes another account\'s kept sign-in although the host still holds the one shown, and its own from the host', async () => {
    const a = signedIn('a'), b = signedIn('b'), restored = vi.fn(async () => ({ data: { session: b }, error: null }))
    native.authSession.mockResolvedValue({ available: true, session: a })
    await expect(phoneHostRestoreSession('b', restored)).resolves.toEqual({ data: { session: b }, error: null })
    expect(restored).toHaveBeenCalledOnce()
    await expect(phoneHostRestoreSession('a', restored)).resolves.toEqual({ data: { session: a }, error: null })
    expect(restored).toHaveBeenCalledOnce()
  })

  it('keeps the host\'s latest sign-in of the account left, then stops the Android host', async () => {
    const rotated = { ...signedIn('a'), refresh_token: 'rotated' }, keep = vi.fn(async () => {})
    native.authSession.mockResolvedValue({ available: true, session: rotated })
    await releasePhoneHost('a', keep)
    expect(keep).toHaveBeenCalledExactlyOnceWith(rotated)
    expect(native.stopHost).toHaveBeenCalledExactlyOnceWith({ ownerId: 'a', clearCredentials: true })
    expect(native.authSession).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'sign_out' }))
  })

  it('keeps nothing of another owner', async () => {
    const keep = vi.fn(async () => {})
    native.authSession.mockResolvedValue({ available: true, session: signedIn('other') })
    await releasePhoneHost('a', keep)
    expect(keep).not.toHaveBeenCalled()
  })

  it('retires the iOS host while the account left is still the published one, and fails the switch when it cannot', async () => {
    native.platform = 'ios'
    native.authSession.mockResolvedValue({ available: false, session: null })
    await releasePhoneHost('a', async () => {})
    expect(native.authSession).toHaveBeenLastCalledWith({ action: 'sign_out' })
    expect(native.stopHost).not.toHaveBeenCalled()
    native.authSession.mockImplementation(async ({ action }: { action: string }) => {
      if (action === 'sign_out') throw new Error('Native host did not stop')
      return { available: false, session: null }
    })
    await expect(releasePhoneHost('a', async () => {})).rejects.toThrow('Native host did not stop')
  })
})
