import type { RuntimeAuth, RuntimeAuthProvider } from '@gugu/core'
import type { PushedRuntimeAuth } from '../runtime-auth-provider'

declare const ownData: unique symbol
/** A sign-in that answers only for the account whose data this process opened. Made by `createAccountAuth` alone. */
export type OwnDataAuthProvider = RuntimeAuthProvider & { readonly [ownData]: true }

/** Read main's provider slot and fill it with a renderer-backed provider on first desktop use. */
interface AccountAuthDeps {
  provider: () => OwnDataAuthProvider | null
  adopt: (provider: OwnDataAuthProvider) => void
  createProvider: () => RuntimeAuthProvider
  pushedAuth: () => PushedRuntimeAuth
  /** Only servers supply this reader. It still knows the owner during a refresh failure. */
  serverAccountId?: () => string | null
  /** Whether the data this process opened is another account's than this one (session-data-dir.ts). */
  anotherAccount: (accountId: string) => boolean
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
 * @@@account-auth — read the account synchronously or await a usable token once.
 *
 * Changing accounts starts this process again on the new one's data, and until then every reader is told nobody is
 * signed in: lists and heartbeats belong to the account signed in alone. `signedIn` is the sign-in itself, for the few
 * that act on the change: signing out, closing an account, the choice about error summaries, and the restart.
 */
export function createAccountAuth(deps: AccountAuthDeps) {
  let source: RuntimeAuthProvider | null = null
  const adoptSource = (created: RuntimeAuthProvider): OwnDataAuthProvider => {
    source = created
    const own = {
      async getAuth(options) {
        const auth = await (options === undefined ? created.getAuth() : created.getAuth(options))
        return auth && deps.anotherAccount(auth.userId) ? null : auth
      },
      retryNow: () => created.retryNow?.(),
    } as OwnDataAuthProvider
    deps.adopt(own)
    return own
  }
  /** main's provider; the desktop one is made on first use and kept. */
  const provider = (): OwnDataAuthProvider => deps.provider() ?? adoptSource(deps.createProvider())
  const signedInId = (): string | null => {
    if (deps.serverAccountId) return deps.serverAccountId()
    const pushed = deps.pushedAuth()
    return typeof pushed === 'object' ? pushed?.userId ?? null : null
  }
  return {
    provider,
    /** Sets what the sign-in is read from (a server holds its own). */
    adoptSource,
    signedIn: {
      provider: (): RuntimeAuthProvider => { provider(); return source! },
      accountId: signedInId,
    },
    accountId(): string | null {
      const id = signedInId()
      return id !== null && deps.anotherAccount(id) ? null : id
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
