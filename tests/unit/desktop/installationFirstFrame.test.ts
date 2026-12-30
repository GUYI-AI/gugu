// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  acceptInstallationSnapshot, hasCapability, installationCapabilities, installationSnapshot,
  loadInstallationCapabilities, resetInstallationCapabilitiesForTest, subscribeInstallationCapabilities,
} from '@gugu/core/cloud/optionalServices'

const backend = { url: 'https://desktop.invalid', anonKey: 'fixture' }
beforeEach(() => {
  vi.stubGlobal('guguOwnServer', backend)
  resetInstallationCapabilitiesForTest()
})

const offered = { release: 'test', capabilities: ['billing', 'other-service'] }
const host = { server: 'https://desktop.invalid/', ...offered }

afterEach(() => {
  resetInstallationCapabilitiesForTest()
  vi.unstubAllGlobals()
  backend.url = 'https://desktop.invalid'
})

it('has no guessed answer while the host is still reading', async () => {
  const response = Promise.withResolvers<Response>()
  const read = loadInstallationCapabilities(() => response.promise)
  expect(installationSnapshot()).toBeNull()
  response.resolve(Response.json(offered))
  await read
  expect(installationSnapshot()).toEqual(host)
})

it.each([true, false])('reuses the startup answer when billing is %s', async billing => {
  const capabilities = billing ? ['billing'] : []
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(capabilities) })
  const frame = structuredClone(installationSnapshot()!)
  resetInstallationCapabilitiesForTest()
  const changed = vi.fn(), fetcher = vi.fn()
  const stop = subscribeInstallationCapabilities(changed)
  try {
    acceptInstallationSnapshot(frame)
    expect(hasCapability('billing')).toBe(billing)
    expect(changed).toHaveBeenCalledOnce()
    expect([...(await loadInstallationCapabilities(fetcher)).capabilities]).toEqual(capabilities)
    expect(fetcher).not.toHaveBeenCalled()
  } finally { stop() }
})

it('does not adopt a snapshot from another server or a different base path', () => {
  for (const url of ['https://elsewhere.invalid', 'https://desktop.invalid/tenant']) {
    backend.url = url
    acceptInstallationSnapshot(host)
    expect(installationCapabilities()).toBeNull()
  }
})

it('omits endpoint details when the configured address includes a query', () => {
  backend.url += '/?test=1'
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['billing']) })
  expect(installationSnapshot()).toBeNull()
})

it('keeps a window read that started before handover, both in flight and after it resolves', async () => {
  const response = Promise.withResolvers<Response>()
  const read = loadInstallationCapabilities(() => response.promise)
  acceptInstallationSnapshot(host)
  expect(installationCapabilities()).toBeNull()
  response.resolve(Response.json({ release: 'new', capabilities: [] }))
  await read
  acceptInstallationSnapshot(host)
  expect(hasCapability('billing')).toBe(false)
  expect(installationCapabilities()?.release).toBe('new')
})
