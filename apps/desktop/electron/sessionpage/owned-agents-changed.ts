import type { RuntimeAuth } from '@gugu/core'
import { onWindowAttached } from '../foundation/server/window-calls'

/**
 * @@@owned-agents-changed - One of my agents was renamed, made or removed anywhere: the window's page hears it on the
 * account log and says so to its main process. Where the sessions are, a removed agent's session ends (the device runtime
 * reads the cloud first), the sessions take the cloud names, and naming takes the numbers used.
 *
 * With accounts in their own processes the sessions are in the account's: the window passes the news on over its link and
 * does nothing itself. News that came while no link was open is not kept: the account's process looks once more whenever
 * the window connects (`lookAgainWhenWindowConnects`). A news that could not be passed on is logged by the page.
 * A server has no window: it reads the account log itself (server-agent-changes.ts).
 */
export function createOwnedAgentsChanged(deps: {
  /** The shown account's process; null where the sessions are in this process. */
  tellAccountProcess: ((removed: boolean) => Promise<unknown>) | null
  endRemovedSessions: () => void
  adoptCloudSessionNames: () => Promise<void> | undefined
  readAuth: () => Promise<RuntimeAuth | null>
  refreshNamingFacts: (auth: RuntimeAuth) => void
}): (removed: boolean) => Promise<void> {
  return async (removed) => {
    if (deps.tellAccountProcess) {
      await deps.tellAccountProcess(removed)
      return
    }
    if (removed) deps.endRemovedSessions()
    void deps.adoptCloudSessionNames()
    const auth = await deps.readAuth()
    if (auth) deps.refreshNamingFacts(auth)
  }
}

export function lookAgainWhenWindowConnects(changed: (removed: boolean) => Promise<void>, failed: (error: unknown) => void): () => void {
  return onWindowAttached(() => { void changed(true).catch(failed) })
}
