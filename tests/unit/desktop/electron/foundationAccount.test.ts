// Who is signed in (electron/foundation/account.ts): main.ts's getters became thin aliases over one module. This pins each
// alias's shape in the windows that matter, with fake deps only: a slot standing in for main.ts `authProvider`, and a
// desktop provider over a pushed session as the renderer pushes it (undefined at boot, null signed out, 'lost').
import { describe, expect, it, vi } from 'vitest'
import { RuntimeAuthError, RuntimeAuthExpiredError, requireRuntimeAuth, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { createAccountAuth, signedInAuth, type OwnDataAuthProvider } from '../../../../apps/desktop/electron/foundation/account'

type Pushed = RuntimeAuth | 'lost' | null | undefined

const A: RuntimeAuth = { accessToken: 'access-a', refreshToken: 'refresh-a', userId: 'user-a' }
const B: RuntimeAuth = { accessToken: 'access-b', refreshToken: 'refresh-b', userId: 'user-b' }
const NOT_SIGNED_IN = 'this machine is not signed in to 咕咕'

function harness(initialSlot: RuntimeAuthProvider | null = null, serverAccountId?: () => string | null) {
  let slot: OwnDataAuthProvider | null = null
  let data: string | null | undefined = undefined
  let pushed: Pushed = undefined
  const createProvider = vi.fn((): RuntimeAuthProvider => ({
    async getAuth() {
      if (pushed === 'lost') throw new RuntimeAuthExpiredError('Session permanently lost')
      return pushed ?? null
    },
  }))
  const adopt = vi.fn((created: OwnDataAuthProvider) => { slot = created })
  const account = createAccountAuth({ provider: () => slot, adopt, createProvider, pushedAuth: () => pushed, serverAccountId,
    anotherAccount: (id) => data !== undefined && data !== id })
  if (initialSlot) account.adoptSource(initialSlot)
  return {
    account, createProvider, adopt,
    slot: () => slot,
    /** Whose data the process has open (undefined: none yet). */
    open: (next: string | null | undefined) => { data = next },
    push: (next: Pushed) => { pushed = next },
  }
}

/** The rejection reason; a promise that resolves fails the test. */
const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(() => { throw new Error('expected a rejection') }, (error: unknown) => error)

async function expectNobody(account: ReturnType<typeof harness>['account'], owner: string) {
  await expect(account.auth()).resolves.toBeNull()
  const plain = await failure(account.requireAuth())
  expect(plain).toBeInstanceOf(Error)
  expect(plain).not.toBeInstanceOf(RuntimeAuthError)
  expect((plain as Error).message).toBe(NOT_SIGNED_IN)
  await expect(account.sessionpageAuth()).resolves.toBeNull()
  const runtime = await failure(requireRuntimeAuth(account.provider(), owner))
  expect(runtime).toBeInstanceOf(RuntimeAuthError)
  expect(runtime).not.toBeInstanceOf(RuntimeAuthExpiredError)
  expect((runtime as Error).message).toBe(`${owner} requires authenticated Supabase runtime auth`)
}

describe('foundation account: who is signed in', () => {
  it('signedInAuth: an auth counts only with both an access token and a user id', () => {
    expect(signedInAuth(A)).toBe(A)
    expect(signedInAuth(null)).toBeNull()
    expect(signedInAuth(undefined)).toBeNull()
    expect(signedInAuth({ accessToken: '', userId: 'user-a' })).toBeNull()
    expect(signedInAuth({ accessToken: 'access-a', userId: '' })).toBeNull()
  })

  it('provider(): makes the desktop provider once, on first use, and keeps it in main\'s slot', () => {
    const { account, createProvider, adopt, slot } = harness()
    expect(slot()).toBeNull()
    const first = account.provider()
    expect(createProvider).toHaveBeenCalledTimes(1)
    expect(adopt).toHaveBeenCalledTimes(1)
    expect(adopt).toHaveBeenCalledWith(first)
    expect(slot()).toBe(first)
    expect(account.provider()).toBe(first)
    expect(createProvider).toHaveBeenCalledTimes(1)
  })

  it('reads the desktop account synchronously without creating a provider', () => {
    const { account, createProvider, push } = harness()
    for (const [session, owner] of [[undefined, null], [A, 'user-a'], ['lost', null], [B, 'user-b'], [null, null]] as const) {
      push(session)
      expect(account.accountId()).toBe(owner)
    }
    expect(createProvider).not.toHaveBeenCalled()
  })

  it('keeps the stored server owner visible while a token refresh fails', async () => {
    const refreshError = new Error('refresh unavailable')
    const getAuth = vi.fn<RuntimeAuthProvider['getAuth']>().mockRejectedValue(refreshError)
    const { account, push } = harness({ getAuth }, () => 'server-owner')
    push(B)
    expect(account.accountId()).toBe('server-owner')
    expect(getAuth).not.toHaveBeenCalled()
    await expect(account.auth({ forceRefresh: true })).rejects.toBe(refreshError)
    expect(getAuth).toHaveBeenCalledWith({ forceRefresh: true })
  })

  it('a provider main already holds (server mode sets it at boot) is the answer, and none is made', async () => {
    const server: RuntimeAuthProvider = { getAuth: async () => A }
    const { account, createProvider, adopt } = harness(server)
    expect(account.signedIn.provider()).toBe(server)
    await expect(account.auth()).resolves.toBe(A)
    await expect(account.requireAuth()).resolves.toBe(A)
    await expect(account.sessionpageAuth()).resolves.toEqual({ accessToken: 'access-a', refreshToken: 'refresh-a', userId: 'user-a' })
    await expect(requireRuntimeAuth(account.provider(), 'server boot')).resolves.toBe(A)
    expect(createProvider).not.toHaveBeenCalled()
    expect(adopt).toHaveBeenCalledTimes(1)
  })

  it('reads main\'s slot on every call: a provider set after the account was made is the one used', async () => {
    const { account, createProvider } = harness()
    account.adoptSource({ getAuth: async () => B })
    await expect(account.requireAuth()).resolves.toBe(B)
    await expect(account.sessionpageAuth()).resolves.toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b', userId: 'user-b' })
    expect(createProvider).not.toHaveBeenCalled()
  })

  it('sessionpageAuth(): never makes the provider; null until main has one, even when someone is signed in', async () => {
    const { account, createProvider, slot, push } = harness()
    push(A)
    await expect(account.sessionpageAuth()).resolves.toBeNull()
    expect(createProvider).not.toHaveBeenCalled()
    expect(slot()).toBeNull()
    account.provider()
    await expect(account.sessionpageAuth()).resolves.toEqual({ accessToken: 'access-a', refreshToken: 'refresh-a', userId: 'user-a' })
  })

  const nobody: Array<[string, Pushed]> = [['boot, nothing pushed yet', undefined], ['signed out', null]]
  it.each(nobody)('%s: nobody, each alias in its own shape', async (_window, pushed) => {
    const { account, push } = harness()
    push(pushed)
    await expect(account.provider().getAuth()).resolves.toBeNull()
    await expectNobody(account, 'extension gateway')
  })

  it('signed in as A: every alias answers A', async () => {
    const { account, push } = harness()
    push(A)
    await expect(account.provider().getAuth()).resolves.toBe(A)
    await expect(account.auth()).resolves.toBe(A)
    await expect(account.requireAuth()).resolves.toBe(A)
    await expect(account.sessionpageAuth()).resolves.toEqual({ accessToken: 'access-a', refreshToken: 'refresh-a', userId: 'user-a' })
    await expect(requireRuntimeAuth(account.provider(), 'App scope')).resolves.toBe(A)
  })

  it('a missing refresh token: the session page reads \'\', the others hand the auth over untouched', async () => {
    for (const refreshToken of [null, undefined]) {
      const auth: RuntimeAuth = { accessToken: 'access-a', refreshToken, userId: 'user-a' }
      const { account, push } = harness()
      push(auth)
      await expect(account.requireAuth()).resolves.toBe(auth)
      await expect(requireRuntimeAuth(account.provider(), 'App scope')).resolves.toBe(auth)
      await expect(account.sessionpageAuth()).resolves.toEqual({ accessToken: 'access-a', refreshToken: '', userId: 'user-a' })
    }
  })

  const halfFilled: Array<[string, RuntimeAuth]> = [
    ['no access token', { accessToken: '', refreshToken: 'refresh-a', userId: 'user-a' }],
    ['no user id', { accessToken: 'access-a', refreshToken: 'refresh-a', userId: '' }],
  ]
  it.each(halfFilled)('a half-filled auth (%s): the provider hands it over, every other alias reads nobody', async (_case, auth) => {
    const { account, push } = harness()
    push(auth)
    await expect(account.provider().getAuth()).resolves.toBe(auth)
    await expectNobody(account, 'gugu integration MCP bridge')
  })

  it('lost: every alias throws the provider\'s RuntimeAuthExpiredError, never its own nobody shape', async () => {
    const { account, push } = harness()
    account.provider()
    push('lost')
    const reads: Array<() => Promise<unknown>> = [
      () => account.provider().getAuth(),
      account.auth,
      account.requireAuth,
      account.sessionpageAuth,
      () => requireRuntimeAuth(account.provider(), 'owner notification commit'),
    ]
    for (const read of reads) {
      const error = await failure(read())
      expect(error).toBeInstanceOf(RuntimeAuthExpiredError)
      expect((error as Error).message).toBe('Session permanently lost')
    }
  })

  it('switching A to B: every alias moves to B at the same push', async () => {
    const { account, push } = harness()
    push(A)
    await expect(account.requireAuth()).resolves.toBe(A)
    push(B)
    const answers = await Promise.all([
      account.provider().getAuth(), account.auth(), account.requireAuth(), account.sessionpageAuth(), requireRuntimeAuth(account.provider(), 'App scope'),
    ])
    expect(answers.map(answer => answer?.userId)).toEqual(['user-b', 'user-b', 'user-b', 'user-b', 'user-b'])
  })

  it.each([['the desktop', false], ['a server', true]] as const)('%s with one account\'s data open: another one signed in is nobody to every reader until the data is its own', async (_where, server) => {
    let serverAuth: RuntimeAuth = A
    const made = server ? harness({ getAuth: async () => serverAuth }, () => serverAuth.userId) : harness()
    const signIn = (auth: RuntimeAuth) => { serverAuth = auth; made.push(auth) }
    const { account, open, slot } = made
    signIn(A)
    account.provider()
    open('user-a')
    await expect(account.requireAuth()).resolves.toBe(A)
    for (const opened of ['user-a', null]) {
      open(opened)
      signIn(B)
      expect(account.accountId()).toBeNull()
      // Main hands the slot itself to its readers too.
      await expect(slot()!.getAuth({ forceRefresh: true })).resolves.toBeNull()
      await expectNobody(account, 'voice call')
      expect(account.signedIn.accountId()).toBe('user-b')
      await expect(account.signedIn.provider().getAuth()).resolves.toBe(B)
    }
    open('user-b')
    expect(account.accountId()).toBe('user-b')
    await expect(account.requireAuth()).resolves.toBe(B)
  })

  it('main\'s slot takes only a provider made here', () => {
    const slot: { provider: OwnDataAuthProvider | null } = { provider: null }
    // @ts-expect-error only createAccountAuth makes one
    slot.provider = { getAuth: async () => A } satisfies RuntimeAuthProvider
    expect(slot.provider).not.toBeNull()
  })

  it('each alias settles in as many microtasks as the main.ts getter it replaced', async () => {
    const { account, slot, push } = harness()
    // The bodies main.ts had, over the same slot (desktopAuthProvider() is the provider() both read).
    const legacyRequireAuth = async () => {
      const auth = await account.provider().getAuth()
      if (!auth?.accessToken || !auth.userId) throw new Error('this machine is not signed in to 咕咕')
      return auth
    }
    const legacySessionpageAuth = async () => {
      const auth = await slot()?.getAuth()
      return auth?.accessToken && auth.userId
        ? { accessToken: auth.accessToken, refreshToken: auth.refreshToken ?? '', userId: auth.userId }
        : null
    }
    const microtasks = async (start: () => Promise<unknown>): Promise<number> => {
      let settled = false
      start().then(() => { settled = true }, () => { settled = true })
      let count = 0
      while (!settled && count < 100) { await Promise.resolve(); count += 1 }
      return count
    }
    // No provider yet: only the session page's getter can run without making one.
    expect(await microtasks(account.sessionpageAuth)).toBe(await microtasks(legacySessionpageAuth))
    for (const pushed of [A, null, 'lost'] as Pushed[]) {
      push(pushed)
      expect(await microtasks(account.requireAuth)).toBe(await microtasks(legacyRequireAuth))
      expect(await microtasks(account.sessionpageAuth)).toBe(await microtasks(legacySessionpageAuth))
    }
  })
})
