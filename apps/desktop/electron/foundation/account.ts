import { requireRuntimeAuth, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'

/** What the account answer reads from main.ts: its `authProvider` slot, and how to fill that slot on first use. */
export interface AccountAuthDeps {
  /** main.ts `authProvider`: in server mode the server's, set at boot; in desktop mode null until first use. */
  provider: () => RuntimeAuthProvider | null
  /** Stores a provider made on first use as main.ts `authProvider`. */
  adopt: (provider: RuntimeAuthProvider) => void
  /** Makes the desktop provider, which reads the session the renderer pushed. */
  createProvider: () => RuntimeAuthProvider
}

/**
 * Who is signed in, read off what a provider answered: an auth counts only with both an access token and a user id;
 * anything else (null, undefined, a half-filled auth) is nobody. A provider that throws (a lost session, a login
 * service that did not answer) throws before this is reached, so that is never read as nobody here.
 */
export function signedInAuth<Auth extends RuntimeAuth>(auth: Auth | null | undefined): Auth | null {
  return auth?.accessToken && auth.userId ? auth : null
}

/**
 * @@@account-auth — the main process's answer to "who is signed in to this machine", from main's one provider.
 *
 * `auth()` is that answer. The other members keep the shapes main.ts has always read it in, and differ only in what
 * they give for nobody: `provider()` is the provider itself, `requireAuth()` throws a plain Error, `sessionpageAuth()`
 * answers null (and turns a missing refresh token into ''), `requireRuntimeAuth(owner)` throws core's RuntimeAuthError.
 * `sessionpageAuth()` alone never makes the provider: until main has one it answers null.
 *
 * `requireAuth()` and `sessionpageAuth()` each await the provider exactly once, as the getters they replace did, and
 * `requireRuntimeAuth(owner)` hands back core's promise as is, rather than going through `auth()`: an extra await would
 * settle every caller's promise a microtask later.
 */
export function createAccountAuth(deps: AccountAuthDeps) {
  const adopted = (created: RuntimeAuthProvider): RuntimeAuthProvider => {
    deps.adopt(created)
    return created
  }
  /** main's provider; the desktop one is made on first use and kept. */
  const provider = (): RuntimeAuthProvider => deps.provider() ?? adopted(deps.createProvider())
  return {
    provider,
    /** The signed-in account's RuntimeAuth, or null for nobody. Makes the provider on first use, as `provider()` does. */
    auth: async (): Promise<RuntimeAuth | null> => signedInAuth(await provider().getAuth()),
    requireAuth: async (): Promise<RuntimeAuth> => {
      const auth = signedInAuth(await provider().getAuth())
      if (!auth) throw new Error('this machine is not signed in to 咕咕')
      return auth
    },
    sessionpageAuth: async (): Promise<{ accessToken: string; refreshToken: string; userId: string } | null> => {
      const auth = signedInAuth(await deps.provider()?.getAuth())
      return auth
        ? { accessToken: auth.accessToken, refreshToken: auth.refreshToken ?? '', userId: auth.userId }
        : null
    },
    requireRuntimeAuth: (owner: string): Promise<RuntimeAuth> => requireRuntimeAuth(provider(), owner),
  }
}
