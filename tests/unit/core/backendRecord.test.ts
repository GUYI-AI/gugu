import { afterEach, describe, expect, it, vi } from 'vitest'
import { backend } from '../../../packages/core/src/cloud/backend'
import { desktopServerChannel } from '../../../packages/core/src/cloud/serverCommand'
import { backendRecord, OFFICIAL_SERVER_DOWNLOAD_BASE } from '../../../scripts/build/backend-record.mts'

const record = (env: Record<string, string>, url = 'https://db.gugu.nextmind.space') => backendRecord(env, url, 'anon')

describe('the backend a build is made with', () => {
  it('is the official one for the domestic release inputs, stable and beta', () => {
    expect(record({})).toEqual({ url: 'https://db.gugu.nextmind.space', anonKey: 'anon', site: 'https://gugu.nextmind.space',
      google: true, serverDownload: OFFICIAL_SERVER_DOWNLOAD_BASE, siteSharesLogin: true })
    expect(record({}, 'https://devdb.gugu.nextmind.space')).toEqual({ url: 'https://devdb.gugu.nextmind.space', anonKey: 'anon',
      site: 'https://gugu.nextmind.space', google: true, serverDownload: OFFICIAL_SERVER_DOWNLOAD_BASE })
  })

  it('has only what another backend states', () => {
    expect(record({ GUGU_SITE_ORIGIN: '', GUGU_GOOGLE_SIGN_IN: '0' }, 'https://own.example')).toEqual({ url: 'https://own.example', anonKey: 'anon' })
  })

  it('does not let a global build fall back to a domestic address by omission', () => {
    expect(() => record({ GUGU_TIER: 'global' }, 'https://api.guguwork.ai')).toThrow('GUGU_SITE_ORIGIN')
  })

  const stated = { GUGU_TIER: 'global', GUGU_SITE_ORIGIN: 'https://guguwork.ai', GUGU_RELAY_URL: '', GUGU_GOOGLE_SIGN_IN: '',
    GUGU_SERVER_DOWNLOAD_BASE: 'https://download.guguwork.ai/releases/server' }

  it('refuses a global build whose backend is not named as the production one: its server packages would be beta', () => {
    expect(() => record(stated, 'https://api.guguwork.ai')).toThrow('GUGU_PRODUCTION_DB_HOST')
  })

  it('reads an empty Google declaration as none', async () => {
    vi.stubEnv('GUGU_PRODUCTION_DB_HOST', 'api.guguwork.ai')
    vi.resetModules()
    const built = (await import('../../../scripts/build/backend-record.mts')).backendRecord(stated, 'https://api.guguwork.ai', 'anon')
    vi.unstubAllEnvs()
    expect(built).toMatchObject({ site: 'https://guguwork.ai', serverDownload: stated.GUGU_SERVER_DOWNLOAD_BASE, siteSharesLogin: true })
    expect(built.google).toBeUndefined()
    expect(record({ GUGU_GOOGLE_SIGN_IN: '' }).google).toBeUndefined()
  })
})

describe('the backend the app is on, once an address is typed', () => {
  const built = { url: 'https://db.own.example', anonKey: 'anon', serverDownload: 'https://packages.own.example/server' }
  const typed = (url: string) => {
    vi.stubGlobal('__GUGU_BACKEND__', built)
    vi.stubGlobal('__GUGU_SERVER_CHANNEL__', 'stable')
    vi.stubGlobal('guguOwnServer', { url, anonKey: 'typed' })
  }
  afterEach(() => vi.unstubAllGlobals())

  it('is the built one when the typed address is the built backend', () => {
    typed('https://db.own.example')
    expect(backend()).toBe(built)
    expect(desktopServerChannel()).toBe('stable')
  })

  it('is another one when the built backend sits under a path of the typed address', () => {
    typed('https://db.own.example')
    vi.stubGlobal('__GUGU_BACKEND__', { ...built, url: 'https://db.own.example/tenant-a' })
    expect(backend()).toEqual({ url: 'https://db.own.example', anonKey: 'typed' })
    vi.stubGlobal('__GUGU_BACKEND__', { ...built, url: 'https://db.own.example/' })
    expect(backend().serverDownload).toBe(built.serverDownload)
  })

  it('has its own downloads and the beta channel when it is another backend', () => {
    typed('https://self.example')
    expect(backend()).toEqual({ url: 'https://self.example', anonKey: 'typed' })
    expect(desktopServerChannel()).toBe('beta')
  })
})
