import { join } from 'node:path'
import { app } from 'electron'
import { log } from '@main/lib/logger'
import { initializeDatabase } from '@main/db/initialize'
import { migrateProjectKind } from '@main/core/projects/operations/migrate-project-kind'
import { copyClaudeHistoryForMovedFolders, migrateCanonicalPaths, migrateSessionOutputPaths } from '@main/core/projects/operations/migrate-canonical-paths'
import { loadHarnessConfigRoots } from '@main/core/agent-hooks/harness-config-roots'
import { sqlite } from '@main/db/client'
import { resolveDatabasePath } from '@main/db/path'
import { backupBeforeTaskToSession, runTaskToSessionOnce } from './migrations/task-to-session'
import { backupBeforeSessionNaming, runSessionNamingOnce } from './migrations/session-naming'
import { tmuxBackendStartupSweepSettled } from './core/pty/tmux-backend-startup-sweep'
import { runPendingAssistantProjectCleanup } from '@main/core/projects/operations/assistant-project-cleanup'
import { managedConfigRoot } from '@main/core/agents/harness-connections'
import { setSessionMessageOutboxReady } from '@main/core/sessions/session-message-router'

export async function initializeSessionHostDatabase(): Promise<void> {
  // Back up before migrating. Export old turns before dropping their table; a failed export stops boot for retry.
  const databasePath = resolveDatabasePath()
  await backupBeforeTaskToSession(sqlite, databasePath)
  await backupBeforeSessionNaming(sqlite, databasePath)
  try {
    const { exportStoredTurnsToJournals } = await import('./core/sessions/session-journal-export')
    await exportStoredTurnsToJournals(sqlite, app.getPath('userData'))
  } catch (error) {
    log.error('sessionJournal: export failed; the database is not migrated until it succeeds', { error: String(error) })
    throw error
  }
  await initializeDatabase()
  const { migrateCustomModelConnections, dropRemovedConnectionKeys } = await import('./core/agents/custom-models')
  migrateCustomModelConnections()
  // #3428 Marking a connection removed used to leave its key in encrypted storage. Retry cleanup on boot without blocking it.
  try {
    await dropRemovedConnectionKeys()
  } catch (e: unknown) {
    log.warn('failed to drop the keys of removed connections', e)
  }
  await runPendingAssistantProjectCleanup(true)
  // #609 Reclassify app-managed directories as workspaces so their sessions appear in Tasks. Boot can retry safely.
  try {
    const demoted = migrateProjectKind(join(app.getPath('userData'), 'project-kind-migration.json'))
    if (demoted.length > 0) log.info('project-kind: app-kept directories are workspaces now', { demoted })
  } catch (error) {
    log.error('project-kind: migration failed; retrying next start', { error: String(error) })
  }
  // @@@canonical-path Rewrite aliases to the canonical spelling, retrying on the next boot if needed.
  try {
    const { moved, conflicts } = migrateCanonicalPaths(join(app.getPath('userData'), 'canonical-path-migration.json'))
    if (moved.length > 0 || conflicts.length > 0) {
      const outputs = await migrateSessionOutputPaths(moved)
      await loadHarnessConfigRoots()
      const claude = await copyClaudeHistoryForMovedFolders([managedConfigRoot('claude')], moved)
      log.info('canonical paths: records now in their one spelling', { moved: moved.length, conflicts: conflicts.length, outputs, claude })
    }
  } catch (error) {
    log.error('canonical paths: migration failed; retrying next start', { error: String(error) })
  }
  // Finish file migrations after the tmux sweep and before opening the outbox.
  await tmuxBackendStartupSweepSettled()
  const migration = { db: sqlite, userData: app.getPath('userData') }
  await runTaskToSessionOnce(migration).then(
    (summary) => { if (summary) log.info('task-to-session: segment 2 done', { summary }) },
    (error: unknown) => log.error('task-to-session: segment 2 failed; retrying next start', { error: String(error) })
  )
  await runSessionNamingOnce(migration).then(
    (summary) => { if (summary) log.info('session-naming: segment 2 done', { summary }) },
    (error: unknown) => log.error('session-naming: segment 2 failed; retrying next start', { error: String(error) })
  )
  await setSessionMessageOutboxReady()
}
