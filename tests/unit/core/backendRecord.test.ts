import { describe, expect, it } from 'vitest'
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
    const stated = { GUGU_TIER: 'global', GUGU_SITE_ORIGIN: 'https://guguwork.ai', GUGU_RELAY_URL: '', GUGU_GOOGLE_SIGN_IN: '0',
      GUGU_SERVER_DOWNLOAD_BASE: 'https://download.guguwork.ai/releases/server' }
    expect(record(stated, 'https://api.guguwork.ai')).toMatchObject({ site: 'https://guguwork.ai', serverDownload: stated.GUGU_SERVER_DOWNLOAD_BASE })
  })
})
