import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { posix } from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const calls: string[] = []
  const phase = (name: string) => vi.fn(async (..._args: unknown[]) => { calls.push(name) })
  const exportStoredTurnsToJournals = phase('journal')
  const migrateCustomModelConnections = vi.fn(() => { calls.push('connections') })
  const dropRemovedConnectionKeys = phase('keys')
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const globals = {
    app: { getPath: () => '/test/data' }, log: logger, path: posix,
    sqlite: {}, resolveDatabasePath: () => '/test/data/sessions.db',
    backupBeforeTaskToSession: phase('task-backup'),
    backupBeforeSessionNaming: phase('naming-backup'),
    loadJournalExporter: async () => ({ exportStoredTurnsToJournals }),
    loadCustomModels: async () => ({ migrateCustomModelConnections, dropRemovedConnectionKeys }),
    initializeDatabase: phase('schema'),
    runPendingAssistantProjectCleanup: phase('assistant-cleanup'),
    migrateProjectKind: vi.fn(() => { calls.push('project-kind'); return [] }),
    migrateCanonicalPaths: vi.fn(() => { calls.push('canonical-paths'); return { moved: [], conflicts: [] } }),
    tmuxBackendStartupSweepSettled: phase('tmux-settled'),
    runTaskToSessionOnce: phase('task-second-segment'),
    runSessionNamingOnce: phase('naming-second-segment'),
    setSessionMessageOutboxReady: phase('outbox-ready'),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const start = source.indexOf('  await backupBeforeTaskToSession(')
  const end = source.indexOf('  // session-life: the single owner', start)
  if (start < 0 || end < 0) throw new Error('Missing session database startup')
  const migrations = source.slice(start, end)
    .replace("import('./core/sessions/session-journal-export')", 'loadJournalExporter()')
    .replace("import('./core/agents/custom-models')", 'loadCustomModels()')
  const { outputText } = ts.transpileModule(`(async () => {${migrations}})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const run = runInNewContext(outputText, globals) as () => Promise<void>
  return { ...globals, calls, run, exportStoredTurnsToJournals, dropRemovedConnectionKeys, logger }
}

describe('embedded database startup', () => {
  it('exports retained turns before schema changes and finishes external migrations before readiness', async () => {
    const f = setup()
    await f.run()
    expect(f.calls).toEqual([
      'task-backup', 'naming-backup', 'journal', 'schema', 'connections', 'keys', 'assistant-cleanup',
      'project-kind', 'canonical-paths', 'tmux-settled', 'task-second-segment', 'naming-second-segment', 'outbox-ready',
    ])
    expect(f.exportStoredTurnsToJournals).toHaveBeenCalledExactlyOnceWith(f.sqlite, '/test/data')
    expect(f.runPendingAssistantProjectCleanup).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('aborts before migrating the schema if retained turn export fails', async () => {
    const f = setup()
    const error = new Error('journal did not persist')
    f.exportStoredTurnsToJournals.mockRejectedValueOnce(error)
    await expect(f.run()).rejects.toBe(error)
    expect(f.logger.error).toHaveBeenCalledExactlyOnceWith(
      'sessionJournal: export failed; the database is not migrated until it succeeds', { error: String(error) },
    )
    expect(f.initializeDatabase).not.toHaveBeenCalled()
    expect(f.setSessionMessageOutboxReady).not.toHaveBeenCalled()
  })

  it('reports optional connection cleanup and external migration failures while reopening the outbox', async () => {
    const f = setup()
    const keyError = new Error('key unavailable')
    const migrationError = new Error('migration unavailable')
    f.dropRemovedConnectionKeys.mockRejectedValueOnce(keyError)
    f.runTaskToSessionOnce.mockRejectedValueOnce(migrationError)
    await f.run()
    expect(f.logger.warn).toHaveBeenCalledExactlyOnceWith('failed to drop the keys of removed connections', keyError)
    expect(f.logger.error).toHaveBeenCalledWith(
      'task-to-session: segment 2 failed; retrying next start', { error: String(migrationError) },
    )
    expect(f.runSessionNamingOnce).toHaveBeenCalledOnce()
    expect(f.setSessionMessageOutboxReady).toHaveBeenCalledOnce()
  })
})
