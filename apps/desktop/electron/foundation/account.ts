import type { RuntimeAuth, RuntimeAuthProvider } from '@gugu/core'
import type { PushedRuntimeAuth } from '../runtime-auth-provider'

/** What the account answer reads from main.ts: its `authProvider` slot, and how to fill that slot on first use. */
export interface AccountAuthDeps {
  /** main.ts `authProvider`: in server mode the server's, set at boot; in desktop mode null until first use. */
  provider: () => RuntimeAuthProvider | null
  /** Stores a provider made on first use as main.ts `authProvider`. */
  adopt: (provider: RuntimeAuthProvider) => void
  /** Makes the desktop provider, which reads the session the renderer pushed. */
  createProvider: () => RuntimeAuthProvider
  pushedAuth: () => PushedRuntimeAuth
  /** Only servers supply this reader. It still knows the owner during a refresh failure. */
  serverAccountId?: () => string | null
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
 * `accountId()` reads the current identity synchronously. `auth()` gives callers a usable token. Its aliases
 * preserve the two existing contracts for a missing login. Each awaits the provider exactly once.
 */
export function createAccountAuth(deps: AccountAuthDeps) {
  const adopted = (created: RuntimeAuthProvider): RuntimeAuthProvider => {
    deps.adopt(created)
    return created
  }
  /** main's provider; the desktop one is made on first use and kept. */
  const provider = (): RuntimeAuthProvider => deps.provider() ?? adopted(deps.createProvider())
  const read = (source: RuntimeAuthProvider | null, options?: Parameters<RuntimeAuthProvider['getAuth']>[0]) =>
    options === undefined ? source?.getAuth() : source?.getAuth(options)
  return {
    provider,
    accountId(): string | null {
      if (deps.serverAccountId) return deps.serverAccountId()
      const pushed = deps.pushedAuth()
      return typeof pushed === 'object' ? pushed?.userId ?? null : null
    },
    /** The signed-in account's RuntimeAuth, or null for nobody. Makes the provider on first use, as `provider()` does. */
    auth: async (options?: Parameters<RuntimeAuthProvider['getAuth']>[0]): Promise<RuntimeAuth | null> =>
      signedInAuth(await read(provider(), options)),
    requireAuth: async (): Promise<RuntimeAuth> => {
      const auth = signedInAuth(await read(provider()))
      if (!auth) throw new Error('this machine is not signed in to 咕咕')
      return auth
    },
    sessionpageAuth: async (): Promise<{ accessToken: string; refreshToken: string; userId: string } | null> => {
      const auth = signedInAuth(await read(deps.provider()))
      return auth
        ? { accessToken: auth.accessToken, refreshToken: auth.refreshToken ?? '', userId: auth.userId }
        : null
    },
  }
}
