import { createLogger } from '../lib/logger'

export function createDesktopSessionLifeHost(deps: {
  serverMode: boolean
  /** main.ts `const ACCOUNT_HELD`. */
  accountHeld: boolean
  accountId: () => string | null
  readAuth: () => Promise<{ userId: string } | null>
  loadEmdashBridge: () => Pick<typeof import('./emdash-main-bridge'), 'sessionLife'> | null
  desktopClosureHost: () => { isPaused(ownerId: string): Promise<boolean> }
  state: { sessionLifeBooted: boolean }
}) {
  const { serverMode, accountHeld, accountId, readAuth, loadEmdashBridge, desktopClosureHost, state } = deps

  // The window reads its closure's record; an account's process, which has none, is told by the window (accountHeld).
  const mayWork = async (userId: string) => serverMode ? !accountHeld : !await desktopClosureHost().isPaused(userId)

  /** Booted ⇒ the bridge is loaded; a missing bridge here is a broken boot, said loudly. */
  function bootedSessionLife() {
    const bridge = loadEmdashBridge()
    if (!bridge) throw new Error('session-life: the session page module is not loaded')
    return bridge.sessionLife()
  }

  async function sessionLifeLeaveIfChanging(nextUserId: string | null): Promise<void> {
    const current = accountId()
    if (state.sessionLifeBooted && current && current !== nextUserId) await bootedSessionLife().signOut()
  }

  async function sessionLifeEnter(): Promise<void> {
    const userId = accountId()
    if (state.sessionLifeBooted && userId && await mayWork(userId)) await bootedSessionLife().signIn(userId)
  }

  // Session-life first signs in once the backend that owns it is up. Later account changes come through the auth IPC.
  function watchSessionLifeBoot(boot: Promise<void>): void {
    void boot.then(async () => {
      state.sessionLifeBooted = true
      const auth = await readAuth()
      if (auth?.userId && await mayWork(auth.userId)) await bootedSessionLife().signIn(auth.userId)
    }).catch((error: unknown) => createLogger('session-life').error({ error: String(error) }, 'session-life could not sign in at boot'))
  }

  return { bootedSessionLife, sessionLifeLeaveIfChanging, sessionLifeEnter, watchSessionLifeBoot }
}
