import { describe, expect, test, vi } from 'vitest'
import { RuntimeAuthUnavailableError } from '@gugu/core'
import { createPushedRuntimeAuthProvider, type PushedRuntimeAuth } from '../../../../apps/desktop/electron/runtime-auth-provider'

const OWNER = '11000000-0000-4000-8000-000000000001'
const NOW = 1_800_000_000

function token(exp: number): string {
  return 'fixture.' + Buffer.from(JSON.stringify({ sub: OWNER, exp })).toString('base64url') + '.signature'
}

function provider(exp: number, windowOpen = true) {
  let pushed: PushedRuntimeAuth = { accessToken: token(exp), refreshToken: 'refresh-fixture', userId: OWNER }
  const requestRenewal = vi.fn(() => windowOpen)
  const auth = createPushedRuntimeAuthProvider(() => pushed, { requestRenewal, nowSeconds: () => NOW })
  return { auth, requestRenewal, push: (next: PushedRuntimeAuth) => { pushed = next } }
}

describe('the window-pushed auth in main', () => {
  test('a token with time left is handed out and asks for nothing', async () => {
    const { auth, requestRenewal } = provider(NOW + 600)
    await expect(auth.getAuth()).resolves.toMatchObject({ userId: OWNER })
    expect(requestRenewal).not.toHaveBeenCalled()
  })

  test('an expired token is never handed out; the window is asked once to renew it', async () => {
    const { auth, requestRenewal } = provider(NOW - 5)
    await expect(auth.getAuth()).rejects.toBeInstanceOf(RuntimeAuthUnavailableError)
    await expect(auth.getAuth()).rejects.toBeInstanceOf(RuntimeAuthUnavailableError)
    expect(requestRenewal).toHaveBeenCalledOnce()
  })

  test('a token about to expire counts as expired', async () => {
    const { auth, requestRenewal } = provider(NOW + 20)
    await expect(auth.getAuth()).rejects.toBeInstanceOf(RuntimeAuthUnavailableError)
    expect(requestRenewal).toHaveBeenCalledOnce()
  })

  test('the renewed token the window pushes is handed out again', async () => {
    const { auth, requestRenewal, push } = provider(NOW - 5)
    await expect(auth.getAuth()).rejects.toBeInstanceOf(RuntimeAuthUnavailableError)
    push({ accessToken: token(NOW + 3600), refreshToken: 'refresh-fixture-2', userId: OWNER })
    await expect(auth.getAuth()).resolves.toMatchObject({ refreshToken: 'refresh-fixture-2' })
    expect(requestRenewal).toHaveBeenCalledOnce()
  })

  test('a read that forces a refresh (a wake) renews nothing while the token has time left', async () => {
    const { auth, requestRenewal } = provider(NOW + 600)
    await expect(auth.getAuth({ forceRefresh: true })).resolves.toMatchObject({ userId: OWNER })
    expect(requestRenewal).not.toHaveBeenCalled()
  })

  test('with no window to ask, the next read asks again', async () => {
    const { auth, requestRenewal } = provider(NOW - 5, false)
    await expect(auth.getAuth()).rejects.toBeInstanceOf(RuntimeAuthUnavailableError)
    await expect(auth.getAuth()).rejects.toBeInstanceOf(RuntimeAuthUnavailableError)
    expect(requestRenewal).toHaveBeenCalledTimes(2)
  })
})
