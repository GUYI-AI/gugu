import { createLogger } from '../lib/logger'

type SessionLifeBridge = Pick<typeof import('./emdash-main-bridge'), 'sessionLife'>

export function createDesktopSessionLifeHost(deps: {
  serverMode: boolean
  accountId: () => string | null
  readAuth: () => Promise<{ userId: string } | null>
  loadEmdashBridge: () => SessionLifeBridge | null
  desktopClosureHost: () => { isPaused(ownerId: string): Promise<boolean> }
  isBooted: () => boolean
  markBooted: () => void
}) {
  const { serverMode, accountId, readAuth, loadEmdashBridge, desktopClosureHost, isBooted, markBooted } = deps

  /** Booted ⇒ the bridge is loaded; a missing bridge here is a broken boot, said loudly. */
  function bootedSessionLife() {
    const bridge = loadEmdashBridge()
    if (!bridge) throw new Error('session-life: the session page module is not loaded')
    return bridge.sessionLife()
  }

  async function sessionLifeLeaveIfChanging(nextUserId: string | null): Promise<void> {
    const current = accountId()
    if (isBooted() && current && current !== nextUserId) await bootedSessionLife().signOut()
  }

  async function sessionLifeEnter(): Promise<void> {
    const userId = accountId()
    if (isBooted() && userId && (serverMode || !await desktopClosureHost().isPaused(userId))) await bootedSessionLife().signIn(userId)
  }

  // Session-life first signs in once the backend that owns it is up. Later account changes come through the auth IPC.
  function watchSessionLifeBoot(boot: Promise<void>): void {
    void boot.then(async () => {
      markBooted()
      const auth = await readAuth()
      if (auth?.userId && (serverMode || !await desktopClosureHost().isPaused(auth.userId))) await bootedSessionLife().signIn(auth.userId)
    }).catch((error: unknown) => createLogger('session-life').error({ error: String(error) }, 'session-life could not sign in at boot'))
  }

  return { bootedSessionLife, sessionLifeLeaveIfChanging, sessionLifeEnter, watchSessionLifeBoot }
}
