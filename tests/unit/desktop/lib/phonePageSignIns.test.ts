// @vitest-environment jsdom
// The phone's kept sign-ins (@@@phone-sign-ins): tokens one per account in the native store, the list apart from them, and
// an account left for another stays listed while its push registration and agent host are released.
import type { Session } from '@supabase/supabase-js'
import { beforeEach, expect, it, vi } from 'vitest'

const test = vi.hoisted(() => ({
  platform: 'ios', secrets: new Map<string, string>(), order: [] as string[],
  iosRelease: vi.fn(async () => {}), androidRelease: vi.fn(async () => {}), error: vi.fn(),
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => test.platform } }))
vi.mock('@gugu/core/cloud/config', () => ({ builtInSupabaseUrl: () => 'https://official.example' }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ phoneSignInSecrets: {
  get: async (id: string) => test.secrets.get(id) ?? null,
  write: async (id: string, value: string) => { test.secrets.set(id, value) },
  remove: async (id: string) => { test.secrets.delete(id) },
} }))
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ error: test.error }) }))
vi.mock('../../../../apps/desktop/src/lib/account/phoneHostAuth', () => ({ releasePhoneHost: async (id: string) => { test.order.push(`host ${id}`) } }))

import { phonePageSignIns } from '../../../../apps/desktop/src/lib/account/phonePageSignIns'
import { androidPushReleaseEntry, iosPushReleaseEntry } from '../../../../apps/desktop/src/platform/mobileRuntimeRegistry'
iosPushReleaseEntry.register(test.iosRelease)
androidPushReleaseEntry.register(test.androidRelease)

const session = (id: string, refresh = `refresh-${id}`) =>
  ({ access_token: `access-${id}`, refresh_token: refresh, user: { id, email: `${id}@example.test` } }) as Session
beforeEach(() => { vi.clearAllMocks(); useServer(null); localStorage.clear(); test.secrets.clear(); test.order = []; test.platform = 'ios' })

const useServer = (url: string | null) => { (globalThis as { guguOwnServer?: unknown }).guguOwnServer = url && { url, anonKey: 'key' } }
const issuedBy = (iss: string) => `header.${btoa(JSON.stringify({ iss }))}.signature`

it('lists each kept account with what it said it is, and hands back its latest tokens', async () => {
  await phonePageSignIns.describe('a', { kind: 'personal', name: null })
  // Described before anything was kept: nothing to switch to.
  await expect(phonePageSignIns.list()).resolves.toEqual([])
  await phonePageSignIns.keep(session('a'))
  await phonePageSignIns.keep(session('a', 'renewed'))
  await phonePageSignIns.keep(session('b'))
  await expect(phonePageSignIns.list()).resolves.toEqual([
    { accountId: 'a', email: 'a@example.test', space: { kind: 'personal', name: null }, signedOut: false },
    { accountId: 'b', email: 'b@example.test', space: null, signedOut: false },
  ])
  await expect(phonePageSignIns.open('a')).resolves.toEqual({ access_token: 'access-a', refresh_token: 'renewed' })
  expect(localStorage.getItem('gugu.phoneSignIns.v1')).not.toContain('renewed')
})

it('retains both marks across renewals, never across servers with the same account id', async () => {
  const lab = { kind: 'organization' as const, name: 'Lab', logo: 'data:image/png;base64,AA==', logoDark: 'data:image/png;base64,AQ==' }
  await phonePageSignIns.keep(session('a'))
  await phonePageSignIns.describe('a', lab)
  await phonePageSignIns.keep(session('a'))
  expect((await phonePageSignIns.list())[0]?.space).toEqual(lab)
  useServer('https://own.example')
  await phonePageSignIns.keep(session('a'))
  expect((await phonePageSignIns.list())[0]?.space).toBeNull()
  await phonePageSignIns.describe('a', { kind: 'personal', name: null, avatarUrl: 'https://own.example/a.png' })
  await phonePageSignIns.forget('a')
  expect(await phonePageSignIns.list()).toEqual([])
})

it('forgets one account and only that one', async () => {
  await phonePageSignIns.keep(session('a')); await phonePageSignIns.keep(session('b'))
  await phonePageSignIns.forget('a')
  await expect(phonePageSignIns.open('a')).resolves.toBeNull()
  expect((await phonePageSignIns.list()).map(row => row.accountId)).toEqual(['b'])
})

it('keeps the row of an account whose sign-in was ended, without its tokens, until it is signed in again', async () => {
  await phonePageSignIns.keep(session('a'))
  await phonePageSignIns.describe('a', { kind: 'organization', name: 'Lab' })
  await phonePageSignIns.lost('a')
  await phonePageSignIns.lost('never-kept')
  await expect(phonePageSignIns.open('a')).resolves.toBeNull()
  await expect(phonePageSignIns.list()).resolves.toEqual([{ accountId: 'a', email: 'a@example.test', space: { kind: 'organization', name: 'Lab' }, signedOut: true }])
  await phonePageSignIns.keep(session('a'))
  expect((await phonePageSignIns.list())[0]!.signedOut).toBe(false)
})

it('says an account is disabled once told so, until it is signed in again', async () => {
  await phonePageSignIns.keep(session('a'))
  await phonePageSignIns.describe('a', { kind: 'organization', name: 'Lab', address: 'me@lab.test' })
  await phonePageSignIns.lost('a', true)
  // Found lost again, by a switch that knows no more: it stays said.
  await phonePageSignIns.lost('a')
  await expect(phonePageSignIns.list()).resolves.toEqual([{ accountId: 'a', email: 'a@example.test',
    space: { kind: 'organization', name: 'Lab', address: 'me@lab.test' }, signedOut: true, disabled: true }])
  await phonePageSignIns.keep(session('a'))
  expect((await phonePageSignIns.list())[0]).not.toHaveProperty('disabled')
})

it.each(['ios', 'android'])('keeps an account left on %s, releasing its push registration and then the host', async platform => {
  test.platform = platform
  const release = platform === 'ios' ? test.iosRelease : test.androidRelease
  release.mockImplementationOnce(async () => { test.order.push('push') })
  await phonePageSignIns.leave(session('a'))
  expect(test.order).toEqual(['push', 'host a'])
  expect((await phonePageSignIns.list()).map(row => row.accountId)).toEqual(['a'])
})

it('still leaves when the push registration cannot be released', async () => {
  test.iosRelease.mockRejectedValueOnce(new Error('offline'))
  await phonePageSignIns.leave(session('a'))
  expect(test.order).toEqual(['host a'])
  expect(test.error).toHaveBeenCalledOnce()
})

it('keeps a renewal of a kept account not shown, and none of one whose sign-in is gone', async () => {
  await phonePageSignIns.keep(session('a'))
  await phonePageSignIns.renewed('a', { access_token: 'access-2', refresh_token: 'refresh-2' })
  await expect(phonePageSignIns.open('a')).resolves.toEqual({ access_token: 'access-2', refresh_token: 'refresh-2' })
  await phonePageSignIns.lost('a')
  await phonePageSignIns.renewed('a', { access_token: 'access-3', refresh_token: 'refresh-3' })
  await phonePageSignIns.renewed('never-kept', { access_token: 'access-3', refresh_token: 'refresh-3' })
  await expect(phonePageSignIns.open('a')).resolves.toBeNull()
  await expect(phonePageSignIns.open('never-kept')).resolves.toBeNull()
})

const servers = async () => Object.fromEntries((await phonePageSignIns.list()).map(row => [row.accountId, row.server ?? null]))

it('says which server each account is on', async () => {
  await phonePageSignIns.keep(session('a'))
  useServer('https://own.example')
  await phonePageSignIns.keep(session('b'))
  await expect(servers()).resolves.toEqual({ a: null, b: 'https://own.example' })
})

it('shows, after a move, the account of that server shown last that still signs in', async () => {
  vi.useFakeTimers()
  try {
    for (const id of ['a', 'b', 'c']) { vi.advanceTimersByTime(1000); await phonePageSignIns.keep(session(id)) }
    await phonePageSignIns.lost('c')
    await expect(phonePageSignIns.lastShownOn(null)).resolves.toBe('b')
    vi.advanceTimersByTime(1000); await phonePageSignIns.keep(session('a'))
    await expect(phonePageSignIns.lastShownOn(null)).resolves.toBe('a')
    await expect(phonePageSignIns.lastShownOn('https://own.example')).resolves.toBeNull()
  } finally { vi.useRealTimers() }
})

it('hands the account to show after a move to one page only, and only on its own server', async () => {
  useServer('https://own.example')
  await phonePageSignIns.keep(session('a'))
  phonePageSignIns.arriveAt('a')
  expect(phonePageSignIns.arriving()).toBe('a')
  expect(phonePageSignIns.arriving()).toBeNull()
  phonePageSignIns.arriveAt('a')
  useServer(null)
  expect(phonePageSignIns.arriving()).toBeNull()
})

it('hands no sign-in out on another server, and says so rather than calling it gone', async () => {
  await phonePageSignIns.keep(session('a'))
  useServer('https://own.example')
  await expect(phonePageSignIns.open('a')).rejects.toThrow('belongs to another server')
  useServer(null)
  await expect(phonePageSignIns.open('a')).resolves.toEqual({ access_token: 'access-a', refresh_token: 'refresh-a' })
})

it('takes no sign-in for an official one unless it knows the issuer, also on a row already called official', async () => {
  const lan = issuedBy('http://192.168.1.20:8000/auth/v1')
  localStorage.setItem('gugu.phoneSignIns.v1', JSON.stringify({ unplaced: { email: 'unplaced@example.test' }, calledOfficial: { email: 'called@example.test', server: null } }))
  for (const id of ['unplaced', 'calledOfficial']) test.secrets.set(id, JSON.stringify({ access_token: lan, refresh_token: id }))
  await expect(servers()).resolves.toEqual({ unplaced: 'http://192.168.1.20:8000', calledOfficial: 'http://192.168.1.20:8000' })
  await expect(phonePageSignIns.open('unplaced')).rejects.toThrow('belongs to another server')
})

it('places an account saved without its server by who issued its sign-in, signing nobody out', async () => {
  const old = { official: 'https://official.example/auth/v1', internal: 'http://127.0.0.1:54321/auth/v1', own: 'https://own.example:8443/auth/v1' }
  localStorage.setItem('gugu.phoneSignIns.v1', JSON.stringify({ ...Object.fromEntries(Object.keys(old).map(id => [id, { email: `${id}@example.test` }])), ended: { email: 'ended@example.test', signedOut: true } }))
  for (const [id, iss] of Object.entries(old)) test.secrets.set(id, JSON.stringify({ access_token: issuedBy(iss), refresh_token: id }))
  await expect(servers()).resolves.toEqual({ official: null, internal: null, own: 'https://own.example:8443', ended: null })
  expect([...test.secrets.keys()]).toEqual(['official', 'internal', 'own'])
})
