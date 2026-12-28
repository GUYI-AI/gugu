// Connecting to a typed server brings along what that server wears before sign-in.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { BRAND_KEY, BRAND_POSTER_KEY, type StoredLook } from '../../../../../shared/brand-storage'
import type { OwnServerHost } from '../../../../../shared/own-server'
import { openCarriedOverLink, phoneOwnServerHost } from '@/mobile/own-server/installPhoneOwnServer'
import { watchNativeOpenedLinks } from '@/platform/capacitorOpenedLinks'
import { leaveAddress, openAddress, submitAddress, typeAddress } from '@/pages/login/ownServerStore'

const seam = vi.hoisted(() => ({ serverLook: undefined as undefined | ((server: unknown) => Promise<unknown>), serverLink: undefined as undefined | ((text: string) => { server: string; link: string } | null), native: vi.fn(async () => {}) }))
vi.mock('@gugu/edition/renderer', async original => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>()
  return { edition: { ...edition, login: { ...edition.login, get serverLook() { return seam.serverLook }, get serverLink() { return seam.serverLink } } } }
})
vi.mock('@capacitor/core', async original => ({ ...await original<object>(), registerPlugin: () => ({ set: seam.native, clear: async () => {} }) }))

const server = { url: 'https://gugu.example.com', anonKey: 'key' }
const look: StoredLook = { brand: { name: 'Example', slogan: '', sloganEn: '', word: '', logo: null, logoDark: null, accent: null, emptyBare: false }, poster: 'data:image/webp;base64,AA==' }
const probe = vi.fn<OwnServerHost['probe']>(async () => ({ ok: true, server }))
const connect = vi.fn<OwnServerHost['connect']>(async () => ({ ok: true, server }))
const host = globalThis as { guguOwnServerHost?: OwnServerHost }

beforeEach(() => { host.guguOwnServerHost = { probe, connect, leave: vi.fn(async () => {}) } })
afterEach(() => {
  leaveAddress()
  delete host.guguOwnServerHost
  seam.serverLook = undefined
  seam.serverLink = undefined
  vi.clearAllMocks()
  localStorage.clear()
})

/** The person types an address and presses connect. */
async function join() {
  openAddress()
  typeAddress('gugu.example.com')
  submitAddress()
  await until('the server is connected to', () => connect.mock.calls.length === 1)
}

it('reads the server\u2019s look only once connect is pressed, and hands it over', async () => {
  const read = vi.fn(async () => look)
  seam.serverLook = read
  openAddress()
  typeAddress('gugu.example.com')
  await until('the address has been checked', () => probe.mock.calls.length === 1)
  expect(read).not.toHaveBeenCalled()
  submitAddress()
  await until('the server is connected to', () => connect.mock.calls.length === 1)
  expect(read).toHaveBeenCalledExactlyOnceWith(server)
  expect(connect).toHaveBeenCalledExactlyOnceWith(server.url, undefined, look)
})

it('takes a pasted link that names its server: that server, with the link going along', async () => {
  const pasted = 'https://gugu.example.com/invite#token', link = 'gugu://invite?server=https%3A%2F%2Fgugu.example.com#token'
  seam.serverLink = text => text === pasted ? { server: server.url, link } : null
  openAddress()
  typeAddress(pasted)
  submitAddress()
  await until('the server is connected to', () => connect.mock.calls.length === 1)
  expect(probe).toHaveBeenLastCalledWith(server.url)
  expect(connect).toHaveBeenCalledExactlyOnceWith(server.url, link)
})

it.each([
  ['has no look', async () => null],
  ['cannot be read', async () => { throw new Error('refused') }],
])('connects all the same to a server that %s', async (_case, read) => {
  seam.serverLook = read
  await join()
  expect(connect).toHaveBeenCalledExactlyOnceWith(server.url)
})

it('is stored by the phone before the page is loaded again, and taken back if the switch fails', async () => {
  vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({ service: 'gugu', anonKey: 'key' }))
  localStorage.setItem(BRAND_KEY, '"before"')
  seam.native.mockRejectedValueOnce(new Error('native refused'))
  await expect(phoneOwnServerHost.connect(server.url, 'gugu://carried', look)).rejects.toThrow('native refused')
  expect(localStorage.getItem('gugu.own-server-link')).toBeNull()
  expect(localStorage.getItem(BRAND_KEY)).toBe('"before"')
  expect(localStorage.getItem(BRAND_POSTER_KEY)).toBeNull()
})

it('hands a link held over the phone\u2019s reload to everyone watching opened links as the App mounts, once', async () => {
  localStorage.setItem('gugu.own-server-link', 'gugu://carried')
  openCarriedOverLink()
  openCarriedOverLink()
  // The App's watchers mount in one turn: the referral field's first, the edition's after it.
  const first: string[] = [], second: string[] = [], later: string[] = []
  const stops = [first, second].map(seen => watchNativeOpenedLinks(url => seen.push(url), () => {}))
  expect([first, second]).toEqual([['gugu://carried'], ['gugu://carried']])
  await Promise.resolve()
  stops.push(watchNativeOpenedLinks(url => later.push(url), () => {}))
  expect(later).toEqual([])
  expect(localStorage.getItem('gugu.own-server-link')).toBeNull()
  for (const stop of stops) stop()
})
