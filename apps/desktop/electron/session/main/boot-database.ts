import { app } from 'electron'
import { log } from '@main/lib/logger'
import { initializeDatabase } from '@main/db/initialize'
import { migrateProjectKind } from '@main/core/projects/operations/migrate-project-kind'
import { canonicalPathMoves, copyClaudeHistoryForMovedFolders, migrateCanonicalPaths, migrateSessionOutputPaths } from '@main/core/projects/operations/migrate-canonical-paths'
import { loadHarnessConfigRoots } from '@main/core/agent-hooks/harness-config-roots'
import { sqlite } from '@main/db/client'
import { resolveDatabasePath } from '@main/db/path'
import { backupBeforeTaskToSession, runTaskToSessionOnce } from './migrations/task-to-session'
import { backupBeforeSessionNaming, runSessionNamingOnce } from './migrations/session-naming'
import { tmuxBackendStartupSweepSettled } from './core/pty/tmux-backend-startup-sweep'
import { runPendingAssistantProjectCleanup } from '@main/core/projects/operations/assistant-project-cleanup'
import { managedConfigRoot } from '@main/core/agents/harness-connections'
import { dataPath } from '@gugu/core/local/state/localData'
import { moveSkillSettings } from './core/projects/operations/moved-paths'

export async function initializeSessionHostDatabase(): Promise<void> {
  // Back up before migrating. Export old turns before dropping their table; a failed export stops boot for retry.
  const databasePath = resolveDatabasePath()
  await backupBeforeTaskToSession(sqlite, databasePath)
  await backupBeforeSessionNaming(sqlite, databasePath)
  try {
    const { exportStoredTurnsToJournals } = await import('./core/sessions/session-journal-export')
    await exportStoredTurnsToJournals(sqlite)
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
  // Not awaited: it asks the backend for the account's retired assistant and for this device's row, and the start waits
  // for neither. What cannot move once its sessions are mounted is kept for a later start (`pending-restart`).
  void runPendingAssistantProjectCleanup(true).catch((error: unknown) => log.error('assistant-project-cleanup: not run', { error: String(error) }))
  // #609 Reclassify app-managed directories as workspaces so their sessions appear in Tasks. Boot can retry safely.
  try {
    const demoted = migrateProjectKind(dataPath(app.getPath('userData'), 'project-kind-migration.json'))
    if (demoted.length > 0) log.info('project-kind: app-kept directories are workspaces now', { demoted })
  } catch (error) {
    log.error('project-kind: migration failed; retrying next start', { error: String(error) })
  }
  // @@@canonical-path Rewrite aliases to the canonical spelling, retrying on the next boot if needed.
  try {
    const moves = canonicalPathMoves()
    if (moves.length > 0) {
      const outputs = await migrateSessionOutputPaths(moves)
      await loadHarnessConfigRoots()
      const claude = await copyClaudeHistoryForMovedFolders([managedConfigRoot('claude')], moves)
      log.info('canonical paths: what goes by the folders is at their one spelling', { outputs, claude })
    }
    const { moved, conflicts } = migrateCanonicalPaths(dataPath(app.getPath('userData'), 'canonical-path-migration.json'))
    if (moved.length > 0 || conflicts.length > 0) log.info('canonical paths: records now in their one spelling', { moved: moved.length, conflicts: conflicts.length })
  } catch (error) {
    log.error('canonical paths: migration failed; retrying next start', { error: String(error) })
  }
  await moveSkillSettings().catch((error: unknown) => log.error('skill settings: still at the old paths; retrying next start', { error: String(error) }))
  // Finish file migrations after the tmux sweep.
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
}
