// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { resolveRelayEndpoint } from '@gugu/core/cloud/remoteTunnel'
import { siteOrigin } from '@gugu/core/shared/siteOrigin'
import { backend } from '@gugu/core/cloud/backend'
import { OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { faultOfNetworkError, typedAddress } from '../../../apps/desktop/shared/own-server'
import { probeOwnServer } from '../../../apps/desktop/electron/own-server-host'
import { phoneOwnServerHost } from '../../../apps/desktop/src/mobile/own-server/installPhoneOwnServer'
import { phoneSignInsEntry } from '../../../apps/desktop/src/platform/mobileRuntimeRegistry'

vi.mock('electron', () => ({ app: {}, ipcMain: {}, net: {} }))
const phoneNative = vi.hoisted(() => ({ certificateFault: vi.fn(), set: vi.fn(), clear: vi.fn() }))
const setAside = vi.hoisted(() => vi.fn(async (): Promise<(() => Promise<void>) | null> => async () => {}))
vi.mock('../../../apps/desktop/src/lib/sessionCoordinator', () => ({ sessionCoordinator: { setAside } }))
phoneSignInsEntry.register({ arriveAt: () => {}, lastShownOn: async () => null } as never)
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false }, registerPlugin: () => phoneNative }))

const fresh = { scheme: 'https://' as const, own: false }

describe('the typed server replaces everything this build was compiled with', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('takes over the backend, and leaves no site and no relay of ours', () => {
    vi.stubEnv('GUGU_RELAY_URL', 'frp://token@relay.example:443')
    expect(getSupabaseUrl()).toBe('http://supabase.test.local')
    vi.stubEnv(OWN_SERVER_ENV, JSON.stringify({ url: 'https://own.example', anonKey: 'own-key' }))
    expect(getSupabaseUrl()).toBe('https://own.example')
    expect(getSupabaseAnonKey()).toBe('own-key')
    expect(siteOrigin()).toBeNull()
    expect(resolveRelayEndpoint()).toBeNull()
  })

  it('uses the site, relay and Google sign-in it declares', () => {
    expect(backend().google).toBe(true)
    vi.stubEnv(OWN_SERVER_ENV, JSON.stringify({ url: 'https://own.example', anonKey: 'own-key' }))
    expect(backend().google).toBeUndefined()
    vi.stubEnv(OWN_SERVER_ENV, JSON.stringify({ url: 'https://own.example', anonKey: 'own-key', site: 'https://site.example', relay: 'frp+wss://token@relay.example', google: true }))
    expect(siteOrigin()).toBe('https://site.example')
    expect(resolveRelayEndpoint()).toMatchObject({ serverAddr: 'relay.example', serverPort: 443 })
    expect(backend()).toMatchObject({ google: true, siteSharesLogin: true })
  })

  it('is read from a phone’s storage by whoever asks first, with nothing published beforehand', () => {
    const saved = JSON.stringify({ url: 'https://own.example', anonKey: 'own-key' })
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
    vi.stubGlobal('localStorage', { getItem: () => saved })
    try { expect(getSupabaseUrl()).toBe('https://own.example') }
    finally { vi.unstubAllGlobals(); delete (globalThis as { guguOwnServer?: unknown }).guguOwnServer }
  })

  it('refuses a saved server that lost its key instead of using the built-in one', () => {
    vi.stubEnv(OWN_SERVER_ENV, JSON.stringify({ url: 'https://own.example' }))
    expect(() => getSupabaseUrl()).toThrow('missing')
  })
})

describe('the address box', () => {
  it('reads a pasted link as scheme, address and the part that is not the server', () => {
    expect(typedAddress('HTTP://gugu.example.com:8000/login?x=1', fresh)).toEqual({ scheme: 'http://', own: true, address: 'gugu.example.com:8000', tail: '/login?x=1' })
  })

  it('turns Chinese punctuation into URL punctuation and forgets a written scheme when the text is replaced', () => {
    expect(typedAddress('gugu。example。com：8000', fresh).address).toBe('gugu.example.com:8000')
    expect(typedAddress('other.example', { scheme: 'http://', own: true }, true)).toMatchObject({ scheme: 'https://', own: false })
  })

  it('names what went wrong on the network', () => {
    const url = 'https://a.example'
    expect(faultOfNetworkError('net::ERR_NAME_NOT_RESOLVED', url)).toBe('not-found')
    expect(faultOfNetworkError('net::ERR_CONNECTION_REFUSED', url)).toBe('refused')
    expect(faultOfNetworkError('net::ERR_CERT_DATE_INVALID', url)).toBe('cert-expired')
    expect(faultOfNetworkError('net::ERR_CERT_AUTHORITY_INVALID', url)).toBe('cert')
    expect(faultOfNetworkError('net::ERR_SSL_PROTOCOL_ERROR', url)).toBe('no-https')
    expect(faultOfNetworkError('TimeoutError', url)).toBe('silent')
    expect(faultOfNetworkError('TypeError ENOTFOUND', url)).toBe('not-found')
    expect(faultOfNetworkError('TypeError ECONNREFUSED', url)).toBe('refused')
    expect(faultOfNetworkError('TypeError DEPTH_ZERO_SELF_SIGNED_CERT', url)).toBe('cert')
  })
})

describe('asking a server for its key', () => {
  const answers = (routes: Record<string, Response>) => async (url: string) => routes[new URL(url).pathname] ?? new Response('', { status: 404 })
  const probe = (routes: Record<string, Response>) => probeOwnServer('https://own.example', answers(routes))
  const info = '/functions/v1/server-info'

  it('keeps the origin and the key the server published', async () => {
    await expect(probe({ [info]: Response.json({ service: 'gugu', anonKey: 'k' }) })).resolves.toEqual({ ok: true, server: { url: 'https://own.example', anonKey: 'k' } })
  })

  it('keeps an https site, the relay, and Google where the server has it on', async () => {
    const declared = (site: string, google: boolean) => probe({ [info]: Response.json({ service: 'gugu', anonKey: 'k', site, relay: 'frp+wss://t@relay.example' }),
      '/auth/v1/settings': Response.json({ external: { google } }) })
    await expect(declared('https://site.example/', true)).resolves.toEqual({ ok: true,
      server: { url: 'https://own.example', anonKey: 'k', relay: 'frp+wss://t@relay.example', site: 'https://site.example', google: true } })
    await expect(declared('https://site.example', false)).resolves.not.toHaveProperty('server.google')
    await expect(declared('http://site.example', true)).resolves.not.toHaveProperty('server.site')
  })

  it('does not call a server usable while its sign-in settings cannot be read', async () => {
    await expect(probe({ [info]: Response.json({ service: 'gugu', anonKey: 'k', site: 'https://site.example' }) })).resolves.toEqual({ ok: false, fault: 'broken' })
  })

  it('tells an old installation from an address with no Gugu and from a broken server', async () => {
    await expect(probe({ '/auth/v1/health': new Response('', { status: 401 }) })).resolves.toEqual({ ok: false, fault: 'old' })
    await expect(probe({})).resolves.toEqual({ ok: false, fault: 'no-gugu' })
    await expect(probe({ [info]: new Response('', { status: 502 }) })).resolves.toEqual({ ok: false, fault: 'broken' })
    await expect(probe({ [info]: Response.json({ hello: 'world' }) })).resolves.toEqual({ ok: false, fault: 'no-gugu' })
  })

  it('says offline rather than blaming the server', async () => {
    await expect(probeOwnServer('https://own.example', async () => { throw new Error('egress connect: own.example', { cause: new Error('net::ERR_INTERNET_DISCONNECTED') }) })).resolves.toEqual({ ok: false, fault: 'offline' })
  })
})

describe('asking from a phone, whose WebView only says that a request failed', () => {
  afterEach(() => { vi.unstubAllGlobals(); phoneNative.certificateFault.mockReset() })
  const failing = () => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  }

  it('names the certificate when the native handshake says that was why', async () => {
    failing()
    for (const fault of ['cert', 'cert-expired'] as const) {
      phoneNative.certificateFault.mockResolvedValueOnce({ fault })
      expect(await phoneOwnServerHost.probe('https://a.example')).toEqual({ ok: false, fault })
    }
    expect(phoneNative.certificateFault).toHaveBeenCalledWith({ url: 'https://a.example' })
  })

  it('keeps saying the server does not answer when the certificate was not why', async () => {
    failing()
    phoneNative.certificateFault.mockResolvedValueOnce({ fault: '' })
    expect(await phoneOwnServerHost.probe('https://a.example')).toEqual({ ok: false, fault: 'silent' })
    phoneNative.certificateFault.mockRejectedValueOnce(new Error('not implemented'))
    expect(await phoneOwnServerHost.probe('https://a.example')).toEqual({ ok: false, fault: 'silent' })
  })
})

describe('a phone, whose page storage is one for every server', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([
    ['going back', () => phoneOwnServerHost.leave()],
    ['connecting to a server that brought no look', () => phoneOwnServerHost.connect('https://next.example')],
  ])('takes the last server’s look off when %s', async (_case, move) => {
    const kept = new Map([['gugu.brand', '{"name":"Last"}'], ['gugu.brand.poster', 'data:,'], ['unrelated', 'stays']])
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) } })
    vi.stubGlobal('location', { reload: vi.fn() })
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ service: 'gugu', anonKey: 'key' })))
    phoneNative.set.mockResolvedValue(undefined)
    await move()
    expect(kept.has('gugu.brand')).toBe(false)
    expect(kept.has('gugu.brand.poster')).toBe(false)
    expect(kept.get('unrelated')).toBe('stays')
  })

  it('stays where it is, look and all, when the account shown is not left', async () => {
    const kept = new Map([['gugu.brand', '{"name":"Last"}']])
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) } })
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ service: 'gugu', anonKey: 'key' })))
    phoneNative.set.mockClear()
    setAside.mockResolvedValueOnce(null)
    await expect(phoneOwnServerHost.connect('https://next.example')).resolves.toEqual({ ok: false, fault: 'kept' })
    expect([...kept]).toEqual([['gugu.brand', '{"name":"Last"}']])
    expect(phoneNative.set).not.toHaveBeenCalled()
  })
})
