import { afterEach, expect, test, vi } from 'vitest'
import { IOSOwnerPublication, type IOSOwnerSessionSource } from '../../../../apps/desktop/src/mobile/ios-runtime/iosOwnerPublication'
import type { IOSOwnerClient } from '../../../../apps/desktop/src/mobile/ios-runtime/iosOwnerClient'

const owner = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const installation = '33333333-3333-4333-8333-333333333333'
const binding = (ownerId: string) => ({ ownerId, deviceId: `phone-${installation}-${ownerId}`, installationId: installation })

function harness() {
  let snapshot: ReturnType<IOSOwnerSessionSource['getSnapshot']> = { status: 'anonymous', session: null }
  const listeners = new Set<() => void>()
  const source: IOSOwnerSessionSource = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    captureAuthHandoff: async () => undefined,
  }
  const client = {
    available: () => true,
    publish: vi.fn(async ({ ownerId }: { ownerId: string; accessToken: string }) => binding(ownerId)),
    getBinding: vi.fn(async (ownerId: string) => binding(ownerId)),
    retire: vi.fn(async () => undefined),
  } satisfies IOSOwnerClient
  let foreground = () => {}
  const publication = new IOSOwnerPublication(source, client, (changed) => { foreground = changed; return () => {} }, () => Date.now())
  const signIn = (ownerId: string, accessToken: string, expiresInSeconds: number) => {
    snapshot = { status: 'authenticated', session: { user: { id: ownerId }, access_token: accessToken, expires_at: Date.now() / 1_000 + expiresInSeconds } } as never
    listeners.forEach(listener => listener())
  }
  const signOut = () => { snapshot = { status: 'anonymous', session: null }; listeners.forEach(listener => listener()) }
  // Settle promise chains without firing the hour-long expiry timer.
  const settle = () => vi.advanceTimersByTimeAsync(10)
  return { publication, client, signIn, signOut, settle, resume: () => foreground(), suspend: (ms: number) => { vi.setSystemTime(Date.now() + ms) } }
}

afterEach(() => { vi.useRealTimers() })

// iOS suspends the WebView in background, so the token expires there and the expiry timer and the coordinator's refresh
// both fire on resume. The expired token still names the signed-in owner: retiring it would make native verify that
// expired token, which the server refuses, and the refreshed session could never be written.
test('an expired token for the same owner waits for the refreshed token instead of retiring the native owner', async () => {
  vi.useFakeTimers()
  const h = harness()
  h.signIn(owner, 'token-a', 3_600)
  h.publication.start()
  await h.settle()
  expect(h.publication.getSnapshot()).toMatchObject({ status: 'ready', binding: binding(owner) })

  h.suspend(3_700_000)
  h.resume()
  await h.settle()
  expect(h.client.retire).not.toHaveBeenCalled()
  expect(h.publication.getSnapshot().status).toBe('waiting')

  h.signIn(owner, 'token-b', 3_600)
  await h.settle()
  expect(h.client.retire).not.toHaveBeenCalled()
  expect(h.client.publish).toHaveBeenLastCalledWith({ ownerId: owner, accessToken: 'token-b' })
  expect(h.publication.getSnapshot()).toMatchObject({ status: 'ready', binding: binding(owner) })
})

test('signing out still retires the native owner', async () => {
  vi.useFakeTimers()
  const h = harness()
  h.signIn(owner, 'token-a', 3_600)
  h.publication.start()
  await h.settle()
  h.signOut()
  await h.settle()
  expect(h.client.retire).toHaveBeenCalledWith(owner)
  expect(h.publication.getSnapshot().status).toBe('waiting')
})

test('another account is published as its own owner', async () => {
  vi.useFakeTimers()
  const h = harness()
  h.signIn(owner, 'token-a', 3_600)
  h.publication.start()
  await h.settle()
  h.signIn(other, 'token-c', 3_600)
  await h.settle()
  expect(h.client.publish).toHaveBeenLastCalledWith({ ownerId: other, accessToken: 'token-c' })
  expect(h.publication.getSnapshot()).toMatchObject({ status: 'ready', binding: binding(other) })
})
