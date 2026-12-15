import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isProcessAlive } from '../server/process-alive'
import { acquireHomeLock } from '../server/server-startup'

/** Before any desktop account opens its directory, exactly one process upgrades the shared installation.
 * Publishing the plan's archive is the completion marker. A crashed holder leaves a resumable plan. */
export async function upgradeDesktopAccounts(serverHome: string, account: string, directory: string, home: string | undefined) {
  const backup = join(serverHome, 'legacy-session-data')
  const complete = () => existsSync(join(backup, 'summary.json'))
  while (!complete()) {
    const release = acquireHomeLock(serverHome, isProcessAlive)
    if (!release) {
      await delay(100)
      continue
    }
    try {
      if (complete()) return
      if (!home) throw new Error('The desktop did not supply its previous GUGU_HOME')
      const { sessionDataDirFor } = await import('../session/main/db/session-data-dir')
      const { upgradeSharedSessions } = await import('../session/main/db/upgrade-shared-sessions')
      upgradeSharedSessions(dirname(dirname(directory)), account, sessionDataDirFor, { home, backup })
    } finally {
      release()
    }
  }
}
