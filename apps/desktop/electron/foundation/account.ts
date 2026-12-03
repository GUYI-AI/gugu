import type { RuntimeAuth, RuntimeAuthProvider } from '@gugu/core'
import type { PushedRuntimeAuth } from '../runtime-auth-provider'

/** Read main's provider slot and fill it with a renderer-backed provider on first desktop use. */
export interface AccountAuthDeps {
  provider: () => RuntimeAuthProvider | null
  adopt: (provider: RuntimeAuthProvider) => void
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

/** @@@account-auth — read the account synchronously or await a usable token once. */
export function createAccountAuth(deps: AccountAuthDeps) {
  const adopted = (created: RuntimeAuthProvider): RuntimeAuthProvider => {
    deps.adopt(created)
    return created
  }
  /** main's provider; the desktop one is made on first use and kept. */
  const provider = (): RuntimeAuthProvider => deps.provider() ?? adopted(deps.createProvider())
  return {
    provider,
    accountId(): string | null {
      if (deps.serverAccountId) return deps.serverAccountId()
      const pushed = deps.pushedAuth()
      return typeof pushed === 'object' ? pushed?.userId ?? null : null
    },
    async auth(options?: Parameters<RuntimeAuthProvider['getAuth']>[0]): Promise<RuntimeAuth | null> {
      const source = provider()
      return signedInAuth(await (options === undefined ? source.getAuth() : source.getAuth(options)))
    },
    requireAuth: async (): Promise<RuntimeAuth> => {
      const auth = signedInAuth(await provider().getAuth())
      if (!auth) throw new Error('this machine is not signed in to 咕咕')
      return auth
    },
    // A session page reads only the provider that already exists.
    sessionpageAuth: async (): Promise<{ accessToken: string; refreshToken: string; userId: string } | null> => {
      const auth = signedInAuth(await deps.provider()?.getAuth())
      return auth
        ? { accessToken: auth.accessToken, refreshToken: auth.refreshToken ?? '', userId: auth.userId }
        : null
    },
  }
}
