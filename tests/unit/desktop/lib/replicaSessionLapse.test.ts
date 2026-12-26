// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { followRendererSession, queryClient, refreshFailure, replica } from '@/lib/replica'

// A session can end without a sign-out (expired, revoked, the account disabled). The person's values wait for their
// return; what was refused to the ended session must not be shown to the next one as its own failure.
const ME = 'lapsed-member'
let answer: () => Promise<string>
const profile = replica({ name: 'test-session-lapse', scope: 'account', read: () => answer() })
const lasting = replica({ name: 'test-session-lapse-lasting', scope: 'account', fresh: Infinity, read: () => answer() })
const refused = () => Promise.reject(new Error('unauthenticated'))
const signIn = () => followRendererSession('SIGNED_IN', ME)
const lapse = () => followRendererSession('REFRESH_EXPIRED', null)

afterEach(() => { followRendererSession('SIGNED_OUT', null); queryClient.clear() })

it('does not hand the next session a refresh the ended one was refused', async () => {
  signIn()
  answer = async () => 'first'
  await profile.fetch()
  answer = refused
  await expect(profile.reread()).rejects.toThrow('unauthenticated')
  expect(refreshFailure(profile.peek())).not.toBeNull()

  lapse()
  signIn()
  expect(profile.peek()).toMatchObject({ state: 'value', value: 'first', error: null })
  answer = async () => 'second'
  expect(await profile.fetch()).toBe('second')
})

it('does not hand the next session a first read the ended one was refused', async () => {
  signIn()
  answer = refused
  await profile.prefetch()
  expect(profile.peek().state).toBe('error')

  lapse()
  signIn()
  expect(profile.peek().state).toBe('unknown')
})

it('does not let a read still on its way from the ended session fail the next one', async () => {
  signIn()
  let fail!: (error: Error) => void
  answer = () => new Promise((_resolve, reject) => { fail = reject })
  const old = profile.prefetch()

  lapse()
  signIn()
  fail(new Error('unauthenticated'))
  await old
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(profile.peek().state).toBe('unknown')
})

it('marks a kept value whose refresh was refused to be read again, however long it stays fresh', async () => {
  signIn()
  answer = async () => 'first'
  await lasting.fetch()
  answer = refused
  await expect(lasting.reread()).rejects.toThrow('unauthenticated')

  lapse()
  signIn()
  expect(lasting.peek()).toMatchObject({ state: 'value', value: 'first', stale: true, error: null })
  answer = async () => 'second'
  expect(await lasting.fetch()).toBe('second')
})

it.each([
  ['a refresh', () => profile.prefetch()],
  ['a reread', () => expect(profile.reread()).rejects.toThrow('unauthenticated')],
])('keeps the value when %s of the ended session fails after the person is back', async (_name, start) => {
  signIn()
  answer = async () => 'kept'
  await profile.fetch()
  let fail!: (error: Error) => void
  answer = () => new Promise((_resolve, reject) => { fail = reject })
  const old = start()

  lapse()
  signIn()
  fail(new Error('unauthenticated'))
  await old
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(profile.peek()).toMatchObject({ state: 'value', value: 'kept', error: null })
})

// A holder (`hold`) does not follow the account as a surface does: nothing but the cache itself reads for it again.
it('reads again for a holder whose first read was on its way when the session ended', async () => {
  signIn()
  answer = () => new Promise(() => undefined)
  const release = profile.hold()

  lapse()
  answer = async () => 'second'
  signIn()
  await vi.waitFor(() => expect(profile.peek()).toMatchObject({ state: 'value', value: 'second' }))
  release()
})

it('reads again for a holder whose refresh the ended session was refused', async () => {
  signIn()
  answer = async () => 'first'
  const release = lasting.hold()
  await vi.waitFor(() => expect(lasting.peek()).toMatchObject({ state: 'value', value: 'first' }))
  answer = refused
  await expect(lasting.reread()).rejects.toThrow('unauthenticated')

  lapse()
  answer = async () => 'second'
  signIn()
  await vi.waitFor(() => expect(lasting.peek()).toMatchObject({ state: 'value', value: 'second', error: null }))
  release()
})

it('keeps what was read for the same person', async () => {
  signIn()
  answer = async () => 'kept'
  await profile.fetch()

  lapse()
  signIn()
  expect(profile.peek()).toMatchObject({ state: 'value', value: 'kept', error: null })
})
