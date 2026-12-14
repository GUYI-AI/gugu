import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { phoneMarket } from '@/components/appSlot/phoneMarket'
import type { MarketHost, MarketIndexVersion } from '@/session/shared/extensions/market'
import type { ReleaseTrustTable } from '@renderer/lib/apps/release/release-trust-web'

const host: MarketHost = { platform: 'phone', appVersion: '0.3.15', apiVersionMin: 12, apiVersionMax: 30 }
const bytes = new TextEncoder().encode('fixture data')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const source = { repo: 'GUYI-AI/fixture', path: 'notes', commit: 'a'.repeat(40) }

function version(version: string, extra: Partial<MarketIndexVersion> = {}): MarketIndexVersion {
  return {
    version, manifest: { apiVersion: 12, platforms: ['phone'] }, apiVersion: 12, minAppVersion: '0.1.0',
    releaseNotes: 'fixture notes', publishedAt: '2026-01-01T00:00:00Z', bytes: bytes.length, sha256,
    bundle: `bundles/example/${version}.zip`, icon: null, source, yanked: null, ...extra,
  }
}

function market(versions: MarketIndexVersion[], trust: ReleaseTrustTable = { schemaVersion: 1, keys: [] }) {
  const index = new TextEncoder().encode(JSON.stringify({ apps: [{ id: 'example', deprecated: null, versions }] }))
  const read = vi.fn(async (path: string, _maxBytes?: number) => path === 'index.json' ? index : bytes)
  const instance = phoneMarket(read, () => host, { read: async () => null, write: async () => {} }, undefined, undefined, trust)
  return { instance, read }
}

it('selects a phone version for installation and the latest compatible version for data', async () => {
  const phone = version('1.0.0')
  const desktop = version('2.0.0', { manifest: { apiVersion: 12, platforms: ['desktop'] } })
  const { instance, read } = market([phone, desktop])
  await expect(instance.fetch('example')).resolves.toMatchObject({ version: '1.0.0', bytes, source })
  await expect(instance.fetchData('example')).resolves.toMatchObject({ version: '2.0.0', bytes, source })
  expect(read).toHaveBeenCalledWith(phone.bundle, phone.bytes)
  expect(read).toHaveBeenCalledWith(desktop.bundle, desktop.bytes)
})

it('rejects an explicitly requested withdrawn or desktop-only version before reading a bundle', async () => {
  const pulled = version('1.0.0', { yanked: { reason: 'withdrawn in the fixture' } })
  const desktop = version('2.0.0', { manifest: { apiVersion: 12, platforms: ['desktop'] } })
  const { instance, read } = market([pulled, desktop])
  await expect(instance.fetch('example', '1.0.0')).rejects.toThrow('was withdrawn: withdrawn in the fixture')
  await expect(instance.fetch('example', '2.0.0')).rejects.toThrow('does not support phone')
  expect(read.mock.calls).toEqual([['index.json'], ['index.json']])
})

it('requires a release proof for an app named by the trust table before reading a bundle', async () => {
  const { instance, read } = market([version('1.0.0')], {
    schemaVersion: 1,
    keys: [{ id: 'fixture', appId: 'example', sourceRepo: source.repo, publicKey: null }],
  })
  await expect(instance.fetch('example')).rejects.toThrow('without the signed release')
  expect(read.mock.calls).toEqual([['index.json']])
})

it('starts both release reads before the manifest settles and stops before the package on failure', async () => {
  const release = { manifest: 'release.json', signature: 'release.sig', keyId: 'fixture' }
  const { instance, read } = market([version('1.0.0', { release })], {
    schemaVersion: 1,
    keys: [{ id: 'fixture', appId: 'example', sourceRepo: source.repo, publicKey: null }],
  })
  const index = read.getMockImplementation()!
  let pending = false
  let overlapped = false
  read.mockImplementation(async path => {
    if (path === 'index.json') return index(path)
    if (path === release.signature) {
      overlapped = pending
      throw new Error('signature unavailable')
    }
    pending = true
    await Promise.resolve()
    pending = false
    throw new Error('manifest unavailable')
  })
  await expect(instance.fetch('example')).rejects.toThrow('manifest unavailable')
  expect(overlapped).toBe(true)
  expect(read.mock.calls).toEqual([['index.json'], ['release.json', 512 * 1024], ['release.sig', 64]])
})
