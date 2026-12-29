// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ value: null as string | null, ios: true,
  get: vi.fn(), write: vi.fn(), authSession: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.ios, getPlatform: () => native.ios ? 'ios' : 'web', isPluginAvailable: () => true },
  registerPlugin: (name: string) => name === 'GuguAuthStorage' ? { get: native.get, write: native.write, remove: async () => {} } : { authSession: native.authSession },
}))

const NOW = Date.parse('2026-12-03T00:00:00Z')
const user = { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', role: 'authenticated',
  email: 'local-exit@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
function session(seconds: number, scope = '44444444-4444-4444-8444-444444444444', ownerId = user.id): Session {
  const exp = NOW / 1000 + seconds
  const payload = Buffer.from(JSON.stringify({ sub: ownerId, exp, session_id: scope })).toString('base64url')
  return { access_token: `fixture.${payload}.synthetic`, refresh_token: `refresh-${seconds}`, token_type: 'bearer', expires_in: seconds, expires_at: exp, user: { ...user, id: ownerId } }
}

describe('iOS local exit through the actual SDK storage and coordinator', () => {
  let stop = () => {}
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(NOW)
    native.ios = true; native.value = JSON.stringify({ state: 'SESSION', raw: JSON.stringify(session(-30)) })
    native.get.mockReset().mockImplementation(async ({ key }: { key: string }) => ({ value: key === 'sb-main' ? native.value : null }))
    native.write.mockReset().mockImplementation(async ({ key, value }: { key: string; value: string }) => { if (key === 'sb-main') native.value = value })
    native.authSession.mockReset().mockResolvedValue({ available: false, session: null })
    window.localStorage.clear()
  })
  afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

  async function start(status: number, pending?: Promise<void>) {
    const refresh = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.includes('/auth/v1/token')) {
        refresh()
        await pending
        return new Response(JSON.stringify(status === 200 ? session(3600) : {
          code: status === 400 ? 'refresh_token_not_found' : 'unexpected_failure',
          error_code: status === 400 ? 'refresh_token_not_found' : 'unexpected_failure', msg: 'refused',
        }), { status, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(user), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    const { supabase, mainAuthSessionStorage, MAIN_AUTH_STORAGE_KEY } = await import('../../../../apps/desktop/src/lib/supabase')
    const { phoneHostGetSession, phoneHostRefreshSession, phoneHostSignOut } = await import('../../../../apps/desktop/src/lib/account/phoneHostAuth')
    const { publishRendererSession } = await import('../../../../apps/desktop/src/lib/sessionPublication')
    const { SessionCoordinator } = await import('../../../../apps/desktop/src/lib/sessionCoordinator')
    const sdkLogout = vi.fn(() => supabase.auth.signOut({ scope: 'local' }))
    const coordinator = new SessionCoordinator({
      getSession: () => phoneHostGetSession(() => supabase.auth.getSession()),
      getUser: access => supabase.auth.getUser(access),
      refreshSession: value => phoneHostRefreshSession(value.refresh_token, () => supabase.auth.refreshSession(value)),
      restoreSession: value => supabase.auth.setSession(value),
      onAuthStateChange: listener => supabase.auth.onAuthStateChange((event, value) => listener(event, value)),
      signOut: () => phoneHostSignOut(sdkLogout),
      hydrateUser: async value => ({ id: value.id, email: value.email ?? '', nickname: 'Test', bio: null }),
      publishSession: publishRendererSession, writeMirror: async () => {}, clearMirror: async () => {},
      loadPersistedSession: async () => mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY),
      getPersistedSessionState: () => mainAuthSessionStorage.getState(),
      commitPersistedSession: (value, signal) => mainAuthSessionStorage.commit(value, signal),
      clearPersistedSession: (value, signal, keepsLogin) => mainAuthSessionStorage.remove(value, signal, keepsLogin),
      subscribeResume: () => () => {},
    })
    stop = coordinator.start()
    await vi.advanceTimersByTimeAsync(30)
    return { coordinator, sdkLogout, supabase, refresh }
  }

  it('permanent refresh refusal automatically clears storage and reaches the login state', async () => {
    const h = await start(400)
    expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'expired', session: null, user: null })
    expect(JSON.parse(native.value!)).toEqual({ state: 'RETIRED_EMPTY' })
    // auth-js initializes from storage as well as serving the coordinator's
    // first getSession; permanent refusal must not start another retry loop.
    const initialRequests = h.refresh.mock.calls.length
    expect(initialRequests).toBeGreaterThan(0)
    expect(initialRequests).toBeLessThanOrEqual(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.refresh).toHaveBeenCalledTimes(initialRequests)
    expect(h.sdkLogout).not.toHaveBeenCalled()
  })

  it('a refreshed login exits offline and the real SDK cannot restore the retired session', async () => {
    const h = await start(200)
    expect(h.coordinator.getSnapshot().session?.access_token).toBe(session(3600).access_token)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
    expect(h.coordinator.getSnapshot()).toMatchObject({ status: 'anonymous', session: null, user: null })
    expect(JSON.parse(native.value!)).toEqual({ state: 'RETIRED_EMPTY' })
    // A sign-out never says the login is kept.
    expect(native.write.mock.calls.filter(([options]) => 'keepsLogin' in options)).toEqual([])
    expect(h.sdkLogout).not.toHaveBeenCalled()
    expect((await h.supabase.auth.getSession()).data.session).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('tells the native side that a login set aside for another server is kept, and takes it back', async () => {
    const h = await start(200)
    native.write.mockClear()
    const back = await h.coordinator.setAside()
    expect(native.write).toHaveBeenCalledExactlyOnceWith({ key: 'sb-main', value: JSON.stringify({ state: 'RETIRED_EMPTY' }), keepsLogin: true })
    await back!()
    expect(JSON.parse(native.value!)).toMatchObject({ state: 'SESSION' })
    expect(h.sdkLogout).not.toHaveBeenCalled()
  })

  it('the desktop fallback still invokes the SDK logout', async () => {
    native.ios = false
    const { phoneHostSignOut } = await import('../../../../apps/desktop/src/lib/account/phoneHostAuth')
    const fallback = vi.fn(async () => ({ error: null }))
    await phoneHostSignOut(fallback)
    expect(fallback).toHaveBeenCalledOnce()
  })

  it('exits while an older refresh is still in flight and ignores its late success', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const h = await start(200, pending)
    expect(h.coordinator.getSnapshot().session?.user.id).toBe(user.id)
    try {
      await expect(h.coordinator.logout()).resolves.toEqual({ success: true })
      expect(h.coordinator.getSnapshot().session).toBeNull()
      expect(JSON.parse(native.value!)).toEqual({ state: 'RETIRED_EMPTY' })
    } finally { release() }
    await vi.advanceTimersByTimeAsync(30)
    expect(h.coordinator.getSnapshot().session).toBeNull()
    expect((await h.supabase.auth.getSession()).data.session).toBeNull()
    expect(h.sdkLogout).not.toHaveBeenCalled()
  })

  it('retires a same-session refresh that was already committing when logout began', async () => {
    let release!: () => void
    const writing = new Promise<void>(resolve => { release = resolve })
    native.write.mockImplementation(async ({ key, value }: { key: string; value: string }) => {
      if (key !== 'sb-main') return
      if (JSON.parse(value).state === 'SESSION') await writing
      native.value = value
    })
    const h = await start(200)
    expect(h.coordinator.getSnapshot().session?.access_token).toBe(session(-30).access_token)
    const exiting = h.coordinator.logout()
    release()
    await expect(exiting).resolves.toEqual({ success: true })
    expect(JSON.parse(native.value!)).toEqual({ state: 'RETIRED_EMPTY' })
    expect(h.coordinator.getSnapshot().session).toBeNull()
  })

  it.each(['another session', 'another owner', 'malformed scope'])('preserves a changed stored login: %s', async kind => {
    const h = await start(200)
    const changed = kind === 'another owner' ? session(7200, undefined, '22222222-2222-4222-8222-222222222222')
      : session(7200, kind === 'another session' ? '55555555-5555-4555-8555-555555555555' : 'not-an-auth-session')
    const saved = JSON.stringify({ state: 'SESSION', raw: JSON.stringify(changed) })
    native.value = saved
    await expect(h.coordinator.logout()).rejects.toMatchObject({ message: 'Persisted auth session changed before cleanup', code: 'auth_storage_invalid' })
    expect(native.value).toBe(saved)
  })
})
