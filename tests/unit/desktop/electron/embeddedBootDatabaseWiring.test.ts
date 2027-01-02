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
  const sqlite = { name: '/test/data/accounts/A/gugu4.db' }
  const globals = {
    app: { getPath: () => '/test/data' }, log: logger, dataPath: posix.join,
    sqlite, resolveDatabasePath: () => sqlite.name,
    backupBeforeTaskToSession: phase('task-backup'),
    backupBeforeSessionNaming: phase('naming-backup'),
    loadJournalExporter: async () => ({ exportStoredTurnsToJournals }),
    loadCustomModels: async () => ({ migrateCustomModelConnections, dropRemovedConnectionKeys }),
    initializeDatabase: phase('schema'),
    runPendingAssistantProjectCleanup: phase('assistant-cleanup'),
    migrateProjectKind: vi.fn(() => { calls.push('project-kind'); return [] }),
    canonicalPathMoves: vi.fn(() => [] as object[]),
    migrateSessionOutputPaths: phase('outputs'), loadHarnessConfigRoots: vi.fn(async () => {}), managedConfigRoot: () => '/claude',
    copyClaudeHistoryForMovedFolders: phase('claude-history'),
    migrateCanonicalPaths: vi.fn(() => { calls.push('canonical-paths'); return { moved: [], conflicts: [] } }),
    moveSkillSettings: phase('skill-settings'),
    tmuxBackendStartupSweepSettled: phase('tmux-settled'),
    runTaskToSessionOnce: phase('task-second-segment'),
    runSessionNamingOnce: phase('naming-second-segment'),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/boot-database.ts', import.meta.url), 'utf8')
  const migrations = source
    .replace("await import('./core/sessions/session-journal-export')", 'await loadJournalExporter()')
    .replace("await import('./core/agents/custom-models')", 'await loadCustomModels()')
  const { outputText } = ts.transpileModule(migrations, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const run = runInNewContext(`${outputText}\nexports.initializeSessionHostDatabase`, {
    ...globals, exports: {}, require: (name: string) => name === 'node:path' ? posix : globals,
  }) as () => Promise<void>
  return { ...globals, calls, run, exportStoredTurnsToJournals, dropRemovedConnectionKeys, logger }
}

describe('embedded database startup', () => {
  it('exports retained turns before schema changes and finishes external migrations before readiness', async () => {
    const f = setup()
    await f.run()
    expect(f.calls).toEqual([
      'task-backup', 'naming-backup', 'journal', 'schema', 'connections', 'keys', 'assistant-cleanup',
      'project-kind', 'canonical-paths', 'skill-settings', 'tmux-settled', 'task-second-segment', 'naming-second-segment',
    ])
    // The exporter derives its marker from the open database. Passing the machine root would skip other accounts.
    expect(f.exportStoredTurnsToJournals).toHaveBeenCalledExactlyOnceWith(f.sqlite)
    expect(f.runPendingAssistantProjectCleanup).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('does not hold the start for the assistant cleanup, which reads from the backend', async () => {
    const f = setup()
    f.runPendingAssistantProjectCleanup.mockImplementation(() => new Promise<void>(() => {}))
    await f.run()
    expect(f.calls.at(-1)).toBe('naming-second-segment')
  })

  it('brings what goes by a folder\'s path before the rows, and leaves the rows for the next start when it cannot', async () => {
    const f = setup()
    f.canonicalPathMoves.mockReturnValue([{ from: '/a', to: '/b' }])
    await f.run()
    expect(f.calls.slice(8, 11)).toEqual(['outputs', 'claude-history', 'canonical-paths'])
    f.copyClaudeHistoryForMovedFolders.mockRejectedValueOnce(new Error('ENOSPC'))
    await f.run()
    expect(f.migrateCanonicalPaths).toHaveBeenCalledOnce()
    expect(f.runSessionNamingOnce).toHaveBeenCalledTimes(2)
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
  })

  it('reports optional connection cleanup and external migration failures and finishes startup', async () => {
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
  })
})
