import { createLogger } from '../lib/logger'

export function createDesktopSessionLifeHost(deps: {
  /** main.ts `const ACCOUNT_HELD`. */
  accountHeld: boolean
  readAuth: () => Promise<{ userId: string } | null>
  loadEmdashBridge: () => Pick<typeof import('./emdash-main-bridge'), 'sessionLife'> | null
  state: { sessionLifeBooted: boolean }
}) {
  const { accountHeld, readAuth, loadEmdashBridge, state } = deps

  /** Booted ⇒ the bridge is loaded; a missing bridge here is a broken boot, said loudly. */
  function bootedSessionLife() {
    const bridge = loadEmdashBridge()
    if (!bridge) throw new Error('session-life: the session page module is not loaded')
    return bridge.sessionLife()
  }

  // Session-life signs in once the backend that owns it is up. A change of account ends this process.
  function watchSessionLifeBoot(boot: Promise<void>): void {
    void boot.then(async () => {
      state.sessionLifeBooted = true
      const auth = await readAuth()
      if (auth?.userId && !accountHeld) await bootedSessionLife().signIn(auth.userId)
    }).catch((error: unknown) => createLogger('session-life').error({ error: String(error) }, 'session-life could not sign in at boot'))
  }

  return { bootedSessionLife, watchSessionLifeBoot }
}
