import * as path from 'node:path'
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
  // --- DB first (index.ts:112-122). Migrations run here; controllers assume a migrated DB. ---
  // task → session(DESIGN §4.2):迁移前整库备份 → 段 1(0032,在 initializeDatabase 里)→ 段 2(库外:tmux 名、
  // 名册、浏览器分区、无主附件)。段 2 必须赶在任何会话恢复、tmux 重连、名册加载、浏览器会话之前,并且等启动时
  // 那次 tmux 后台清扫落定(改名改到一半被它看见会收掉后台)。段 2 失败不拦启动:不写 .done、下次重试,失败项响亮记下。
  await backupBeforeTaskToSession(sqlite, resolveDatabasePath())
  await backupBeforeSessionNaming(sqlite, resolveDatabasePath())
  // The turns only the old turn table holds go into the session journals before a migration drops that table. A
  // failure stops the start here, loudly, before the drop: the next start tries again.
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
  // #3428:先前删掉的连接只打了「已删除」,key 还留在加密存储里。幂等,失败不拦启动。
  try {
    await dropRemovedConnectionKeys()
  } catch (e: unknown) {
    log.warn('failed to drop the keys of removed connections', e)
  }
  await runPendingAssistantProjectCleanup(true)
  // #609 已有的、登记在 ~ / task-home / GUGU_HOME 底下的项目改成 workspace(会话随之列进「任务」);幂等,失败不拦启动。
  try {
    const demoted = migrateProjectKind(path.join(app.getPath('userData'), 'project-kind-migration.json'))
    if (demoted.length > 0) log.info('project-kind: app-kept directories are workspaces now', { demoted })
  } catch (error) {
    log.error('project-kind: migration failed; retrying next start', { error: String(error) })
  }
  // @@@canonical-path 记录里的路径只留一种写法(别名 `accounts/<id>` → `account` 等);幂等,失败不拦启动、下次重试。
  try {
    const { moved, conflicts } = migrateCanonicalPaths(path.join(app.getPath('userData'), 'canonical-path-migration.json'))
    if (moved.length > 0 || conflicts.length > 0) {
      const outputs = await migrateSessionOutputPaths(moved)
      await loadHarnessConfigRoots()
      const claude = await copyClaudeHistoryForMovedFolders([managedConfigRoot('claude')], moved)
      log.info('canonical paths: records now in their one spelling', { moved: moved.length, conflicts: conflicts.length, outputs, claude })
    }
  } catch (error) {
    log.error('canonical paths: migration failed; retrying next start', { error: String(error) })
  }
  await tmuxBackendStartupSweepSettled()
  await runTaskToSessionOnce({ db: sqlite, userData: app.getPath('userData') }).then(
    (summary) => { if (summary) log.info('task-to-session: segment 2 done', { summary }) },
    (error: unknown) => log.error('task-to-session: segment 2 failed; retrying next start', { error: String(error) })
  )
  // 名字层(0033 之后):存着的 JSON 与库外文件里的旧键名改成新的。新代码只认新名字,所以同样赶在一切读者之前。
  await runSessionNamingOnce({ db: sqlite, userData: app.getPath('userData') }).then(
    (summary) => { if (summary) log.info('session-naming: segment 2 done', { summary }) },
    (error: unknown) => log.error('session-naming: segment 2 failed; retrying next start', { error: String(error) })
  )
  // 开门即已迁完(退役的 lifecycle 条目在门里先迁走);同上面两段一样不等占用判定。
  await setSessionMessageOutboxReady()
}
