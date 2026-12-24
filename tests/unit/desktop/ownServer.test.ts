// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { resolveRelayEndpoint } from '@gugu/core/cloud/remoteTunnel'
import { siteOrigin } from '@gugu/core/shared/siteOrigin'
import { OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { faultOfNetworkError, typedAddress } from '../../../apps/desktop/shared/own-server'
import { probeOwnServer } from '../../../apps/desktop/electron/own-server-host'

vi.mock('electron', () => ({ app: {}, ipcMain: {}, net: {} }))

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
