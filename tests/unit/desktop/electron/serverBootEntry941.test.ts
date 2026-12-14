import ts from 'typescript'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { initializeDatabase } from '../../../../apps/desktop/electron/session/main/db/initialize'
import * as schema from '../../../../apps/desktop/electron/session/main/db/schema'
import { migrateCustomModels } from '../../../../apps/desktop/electron/session/main/core/agents/custom-model-migration'
import { sessionBootTasks } from '../../../../apps/desktop/electron/session/main/core/boot-tasks'
import { resolveDeviceHostInfo } from '../../../../packages/core/src/cloud/deviceHostInfo'
import { hydrateLife, shouldStartOnHydrate } from '../../../../packages/core/src/local/session-life/step'
import { busyForVersionSwitch, parseAgentStatusView } from '../../../../packages/core/src/shared/agentStatus'
import type { Hold } from '../../../../packages/core/src/local/session-life/types'
import type { EditorBufferService } from '../../../../apps/desktop/electron/session/main/core/editor/editor-buffer-service'
import * as installs from '../../../../apps/desktop/electron/session/main/core/agents/install-progress-ledger'
import { sessionModelFromDecision, type ReportedSessionModel } from '../../../../apps/desktop/electron/session/main/core/sessions/session-model-fact'
import type { SessionPlatformModel } from '../../../../apps/desktop/electron/session/main/core/sessions/platform-model-selection'
import type { emdashSessionpageSessionFacts, onSessionsGone, sessionpageSessionDigest } from '../../../../apps/desktop/electron/session/main/embedded-boot'

vi.mock('../../../../packages/core/src/cloud/remoteTunnel', () => ({ tunnelRelayUp: () => false, tunnelActiveAt: () => null }))
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }))

const requireBuiltin = createRequire(import.meta.url)
const entry = path.resolve(__dirname, '../../../../apps/desktop/electron/session/main/embedded-boot.ts')

interface SessionProjectionSources {
  getSessions: (options?: { includeArchived?: boolean }) => Promise<unknown[]>
  getProjects: () => Promise<unknown[]>
  listSessionStates: (viewer: { accountUserId: string | null }, limit: number, options: { schedules: boolean }) => { projects: unknown[]; sessions: unknown[] }
  agentIdsBySession: () => Promise<Map<string, string>>
  sessionPlatformModels?: (ids: readonly string[]) => Promise<Map<string, SessionPlatformModel | undefined>>
  sessionReportedModels?: (ids: readonly string[]) => Promise<Map<string, ReportedSessionModel>>
}

/** Execute the real composition root; unrelated service boundaries are inert, not a copied boot sequence. */
async function boot(fail: string, fatal = false, presenceProbe?: {
  reconciliation: (names: ReadonlySet<string>) => Promise<void>
  tmuxSessionNames?: ReadonlySet<string>
  tmuxError?: Error
  settleAfterRestart?: (names: ReadonlySet<string>) => Promise<string[]>
  inspect?: (registered: ReturnType<typeof vi.fn>, delivery: ReturnType<typeof vi.fn>) => Promise<void>
  started?: () => void
  registered?: () => void
  deliveryReady?: () => void
  globalVersionProcessSweep?: () => Promise<void>
  lifecycle?: { record: (stage: string) => void; discover: () => Promise<void>; resume: () => Promise<void> }
}, viaModule = false, database?: { initialize: () => Promise<Database.Database>; migrate: () => void; editorBufferService?: EditorBufferService }, projection?: SessionProjectionSources) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-boot-entry941-'))
  const sessions = sessionBootTasks
  for (const failure of sessions.snapshot()) sessions.clearTask(failure.taskId)
  const registered = vi.fn(() => presenceProbe?.registered?.())
  const delivery = vi.fn(() => presenceProbe?.deliveryReady?.())
  const paneRelay = vi.fn()
  const forgetSessionStatus = vi.fn()
  const noteAgentEvent = vi.fn()
  const notifyAppAgentsChanged = vi.fn()
  const checkpoint = vi.fn(async () => {})
  const agentHooks: Array<(event: { type: string; sessionId: string }) => void> = []
  const statusHooks: Array<(event: unknown) => void> = []
  const sessionHooks = new Map<string, (id: string) => void>()
  const rows: Record<string, Array<{ id: string }>> = { sessions: [], projects: [] }
  const states: Array<{ conversationId: string; runtime: 'acp'; status: { status: 'working'; detail: 'running' } }> = []
  const pending = new Map<string, { queued: number[]; dispatching: number[]; ownIds?: Record<number, string> }>()
  const lifeRows = new Map<string, { archived: boolean; hold: Hold | null }>()
  const noop: unknown = new Proxy(function () { return noop }, {
    get(_target, key) {
      if (key === 'then') return undefined
      if (key === Symbol.iterator) return function* () {}
      return noop
    },
  })
  const stub = noop as Record<string, unknown>
  const fault = (operation: string) => () => { if (fail === operation) throw new Error(`refused ${operation}`) }
  const overrides: Record<string, Record<string, unknown>> = {
    './core/agents/install-progress-ledger': installs,
    './core/boot-tasks': { sessionBootTasks: sessions },
    '@main/core/session-timeline/service': { listSessionStates: projection?.listSessionStates ?? (() => ({ projects: [], sessions: states })), activeSessionStates: () => states },
    // Model facts cross the bridge as data. An unmodelled import's no-op proxy is not a model/store result.
    // The digest is read for the signed-in account (account-sessions.ts); nobody is signed in here.
    './account-sessions': { signedInViewer: () => ({ accountUserId: null }) },
    './session-model-fact': { sessionModelFromDecision },
    './platform-model-selection': { sessionPlatformModels: projection?.sessionPlatformModels ?? (async () => new Map()) },
    './session-reported-model': { sessionReportedModels: projection?.sessionReportedModels ?? (async () => new Map()) },
    '@gugu/core/shared/agentStatus': { busyForVersionSwitch, parseAgentStatusView },
    '@main/core/sessions/session-pending': { lifeSessions: () => [...pending.keys()],
      lifePending: () => new Map([...pending].filter(([, rows]) => rows.queued.length > 0 || rows.dispatching.length > 0)), lifeStore: {
      pending: (id: string) => pending.get(id)!, read: (id: string) => lifeRows.get(id) ?? { archived: false, hold: null },
    } },
    '@gugu/core/local/session-life/step': { hydrateLife, shouldStartOnHydrate },
    './core/integrations/integration-connection-service': { integrationConnectionService: new Proxy({ hasPendingAuthorizations: () => false }, { get: (target, key) => key in target ? target[key as keyof typeof target] : stub[key as string] }) },
    '@main/db/schema': { sessions: { name: 'sessions' }, projects: { name: 'projects' } },
    '@main/db/client': { db: { select: () => ({ from: (table: { name: string }) => ({
      where: () => ({ all: () => rows[table.name] }),
    }) }) } },
    electron: { app: { getPath: () => home, getVersion: () => '0.3.1-fixture', isPackaged: true }, session: { defaultSession: { resolveProxy: () => 'DIRECT' } } },
    '@main/db/initialize': { initializeDatabase: async () => {
      if (fatal) throw new Error('database init failed')
      await database?.initialize()
    } },
    './core/agents/custom-models': { migrateCustomModelConnections: () => database?.migrate() },
    '@main/core/editor/editor-buffer-service': { editorBufferService: database?.editorBufferService ?? stub },
    './migrations/task-to-session': { runTaskToSessionOnce: async () => null },
    './migrations/session-naming': { runSessionNamingOnce: async () => null },
    '@main/core/sessions/attachments/session-attachment-store': { sweepOrphanSessionAttachmentDirectories: async () => 0 },
    '@main/core/data-dir-occupancy': { dataDirHeldByAnotherHost: () => ({ held: false }) },
    '@main/core/pty/tmux-session-name': { listTmuxSessionNames: async () => {
      if (presenceProbe?.tmuxError) throw presenceProbe.tmuxError
      return presenceProbe?.tmuxSessionNames ?? new Set()
    } },
    '@main/core/dependencies/probe-orphan-sweep': {
      createProbeOrphanSweepDeps: () => ({}),
      sweepProbeOrphans: async () => presenceProbe?.globalVersionProcessSweep?.(),
    },

    '@main/core/projects/operations/migrate-project-kind': { migrateProjectKind: () => [] },
    '@main/core/usage/run-interval-recorder': { closeInterruptedRunIntervals: fault('interval'), installRunIntervalRecorder: noop },
    '@main/core/sessions/session-deferred-messages': { claimInterruptedDeferredMessages: fault('deferred'), installDeferredMessageDelivery: delivery },
    '@main/core/agent-hooks/presence-interrupt': { reconcileSurvivorsWithPresence: (names: ReadonlySet<string>) => presenceProbe?.reconciliation(names) ?? Promise.resolve() },
    '@main/core/agent-status/agent-status-writer': { agentStatusWriter: {
      initialize: noop, forget: forgetSessionStatus, settleAfterRestart: presenceProbe?.settleAfterRestart ?? fault('status'),
      on: (_name: string, callback: (event: unknown) => void) => { statusHooks.push(callback); return () => {} },
    } },
    '@main/core/acp/emdash-platform-injector': { checkpointEmdashPlatformSession: checkpoint },
    '@main/core/apps/app-agents': { heardAgentEvent: noteAgentEvent },
    '@main/core/apps/app-bridge': { notifyAppAgentsChanged },
    '@main/core/agent-hooks/agent-hook-service': { agentHookService: new Proxy({
      on: (_name: string, callback: (event: { type: string; sessionId: string }) => void) => { agentHooks.push(callback); return () => {} },
    }, { get: (target, key) => key === 'on' ? target.on : stub[key as string] }) },
    '@main/core/projects/project-events': { projectEvents: {
      on: (name: string, callback: (id: string) => void) => { sessionHooks.set(name, callback); return () => {} },
    } },
    '@main/core/sessions/session-events': { sessionEvents: {
      on: (name: string, callback: (id: string) => void) => { sessionHooks.set(name, callback); return () => {} },
    } },
    '@shared/lib/ipc/rpc': { registerRPCRouter: registered },
    './host-ws/device-pane-relay': { installDevicePaneRelay: paneRelay },
  }
  if (presenceProbe?.lifecycle) {
    const { record, discover, resume } = presenceProbe.lifecycle
    overrides['@main/core/sessions/session-life'] = { installSessionLife: () => record('life') }
    overrides['@main/core/sessions/session-name'] = { loadSessionNames: async () => record('names') }
    overrides['@main/core/agents/fork-legs'] = { loadAcpForkHandshakes: async () => record('forks') }
    overrides['../../foundation/egress/harness-proxy'] = { resolveSystemProxy: async () => record('proxy') }
    overrides['@main/core/resource-monitor/resource-sampler'] = { reconcileResourceSampler: async () => record('sampler') }
    overrides['@main/core/dependencies/mise-installer'] = { warmBundledMise: async () => record('warm') }
    overrides['@main/core/dependencies/dependency-managers'] = { ensureAgentDependenciesProbed: discover }
    overrides['./core/agent-status/resume-host-update'] = { resumeHostUpdate: resume }
    overrides['@main/core/install-database-maintenance'] = {
      installDatabaseMaintenance: (browserFeatures: boolean) => {
        record(`maintenance:${browserFeatures}`)
        return async () => {}
      },
    }
  }
  if (projection) {
    overrides['@main/core/sessions/getSessions'] = { getSessions: projection.getSessions }
    overrides['@main/core/projects/operations/getProjects'] = { getProjects: projection.getProjects }
    overrides['@main/core/sessionpage/sessionpage-session-agent'] = { agentIdsBySession: projection.agentIdsBySession }
  }
  overrides['@main/core/agents/install-progress-ledger'] = installs
  overrides['@main/core/boot-tasks'] = overrides['./core/boot-tasks']
  overrides['@main/core/integrations/integration-connection-service'] = overrides['./core/integrations/integration-connection-service']
  overrides['./session-pending'] = overrides['@main/core/sessions/session-pending']
  overrides['./session-events'] = overrides['@main/core/sessions/session-events']
  overrides['./session-life'] = overrides['@main/core/sessions/session-life']
  const bootModules = new Set(['./core/sessions/host-activity', './core/sessions/session-bridge-facts', './boot-recovery', './boot-database', './boot-prepare', './boot-services', './boot-shutdown', './boot-lifecycle', './agent-session-start', './core/extensions/host-extension-apps', './core/sessions/host-session-feeds'])
  const evaluatedModules = new Map<string, object>()
  const load = (id: string): unknown => {
    if (id.startsWith('node:')) return requireBuiltin(id)
    if (bootModules.has(id)) {
      const cached = evaluatedModules.get(id)
      if (cached) return cached
      const exports = {}
      evaluatedModules.set(id, exports)
      evaluateSource(path.resolve(path.dirname(entry), `${id}.ts`), exports)
      return exports
    }
    return new Proxy(overrides[id] ?? {}, { get: (target, key) => key in target ? target[key as string] : stub[key as string] })
  }
  function evaluateSource(file: string, exports: object): void {
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    })
    runInNewContext(compiled.outputText, { require: load, module: { exports }, exports, process, console, Buffer, setTimeout, clearTimeout, setInterval, clearInterval, __dirname: path.dirname(file) })
  }
  const module = { exports: {} as {
    bootSessionHostCore: (options: unknown) => Promise<void>
    bootEmdashModule: (ipcMain: unknown, discovery?: unknown) => Promise<void>
    onSessionsGone: typeof onSessionsGone
    sessionpageBootFailures: () => unknown[]
    sessionpageVersionSwitchActivity: () => { busy: boolean; busyAgents: number }
    emdashSessionpageSessionFacts: typeof emdashSessionpageSessionFacts
    sessionpageSessionDigest: typeof sessionpageSessionDigest
  } }
  evaluateSource(entry, module.exports)
  presenceProbe?.started?.()
  const booting = viaModule
    ? module.exports.bootEmdashModule({}, { scheduleDiscovery: async () => {} })
    : module.exports.bootSessionHostCore({ hostIpc: { ipcMain: {} }, browserFeatures: false, scheduleDiscovery: async () => {} })
  try {
    await presenceProbe?.inspect?.(registered, delivery)
    await booting
    return { paneRelay, sessions, registered, statusHooks, sessionHooks, rows, states, pending, lifeRows,
      forgetSessionStatus, noteAgentEvent, notifyAppAgentsChanged, checkpoint, agentHooks,
      onSessionsGone: module.exports.onSessionsGone,
      activity: module.exports.sessionpageVersionSwitchActivity, readFailures: module.exports.sessionpageBootFailures,
      failures: module.exports.sessionpageBootFailures(), readFacts: module.exports.emdashSessionpageSessionFacts,
      digest: module.exports.sessionpageSessionDigest,
    }
  } finally {
    await booting.catch(() => {})
    fs.rmSync(home, { recursive: true, force: true })
  }
}

describe('real session host boot entry', () => {
  it('keeps task state when tmux inspection fails, while completing host registration', async () => {
    const settle = vi.fn(async (_names: ReadonlySet<string>) => [])
    const reconciliation = vi.fn(async (_names: ReadonlySet<string>) => {})
    const result = await boot('', false, { tmuxError: new Error('tmux socket EACCES'), settleAfterRestart: settle, reconciliation })
    expect(result.registered).toHaveBeenCalledOnce()
    expect(settle).not.toHaveBeenCalled()
    expect(reconciliation).not.toHaveBeenCalled()
  })
  it('still settles interrupted tasks after a confirmed empty tmux inventory', async () => {
    const settle = vi.fn(async (_names: ReadonlySet<string>) => [])
    const reconciliation = vi.fn(async (_names: ReadonlySet<string>) => {})
    await boot('', false, { tmuxSessionNames: new Set(), settleAfterRestart: settle, reconciliation })
    expect(settle).toHaveBeenCalledOnce()
    expect([...settle.mock.calls[0][0]]).toEqual([])
    expect(reconciliation).toHaveBeenCalledOnce()
  })
  it('does not trigger a global version-process sweep during startup', async () => {
    const sweep = vi.fn(async () => {})
    const result = await boot('', false, { reconciliation: async () => {}, globalVersionProcessSweep: sweep })
    expect(result.registered).toHaveBeenCalledOnce()
    expect(sweep).not.toHaveBeenCalled()

  })
  it('keeps old unsaved drafts through startup and still lets the person discard one explicitly', async () => {
    const sqlite = new Database(':memory:')
    try {
      sqlite.exec(`CREATE TABLE editor_buffers (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
        file_path TEXT NOT NULL, content TEXT NOT NULL, updated_at INTEGER NOT NULL
      )`)
      const db = drizzle(sqlite, { schema })
      const serviceFile = path.resolve(__dirname, '../../../../apps/desktop/electron/session/main/core/editor/editor-buffer-service.ts')
      const compiled = ts.transpileModule(fs.readFileSync(serviceFile, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      })
      const serviceModule = { exports: {} as { EditorBufferService: new () => EditorBufferService } }
      const imports: Record<string, unknown> = {
        '@main/db/client': { db }, '@main/db/schema': schema,
        '@main/lib/logger': { log: { error: vi.fn() } },
      }
      runInNewContext(compiled.outputText, {
        module: serviceModule, exports: serviceModule.exports,
        require: (id: string) => imports[id] ?? requireBuiltin(id),
      })
      const editor = new serviceModule.exports.EditorBufferService()
      await editor.saveBuffer('project', 'workspace', 'old.txt', 'unsaved text absent from disk')
      await editor.saveBuffer('project', 'workspace', 'recent.txt', 'recent unsaved text')
      sqlite.prepare('UPDATE editor_buffers SET updated_at = ? WHERE file_path = ?')
        .run(Date.now() - 8 * 24 * 60 * 60 * 1000, 'old.txt')

      await boot('', false, undefined, false, {
        initialize: async () => sqlite, migrate: () => {}, editorBufferService: editor,
      })

      expect(await editor.listBuffers('project', 'workspace')).toEqual(expect.arrayContaining([
        { filePath: 'old.txt', content: 'unsaved text absent from disk' },
        { filePath: 'recent.txt', content: 'recent unsaved text' },
      ]))
      await editor.clearBuffer('project', 'workspace', 'old.txt')
      expect(await editor.listBuffers('project', 'workspace')).toEqual([
        { filePath: 'recent.txt', content: 'recent unsaved text' },
      ])
    } finally { sqlite.close() }
  })
  // A desktop records who on another computer is watching its sessions too: its idle reclaim reads that, and a
  // desktop without the relay answered "No handler" to every subscribe.
  it('a desktop (not server mode) installs the device pane relay', async () => {
    expect(process.env.GUGU_SERVER_MODE).not.toBe('1')
    const result = await boot('', false, undefined, true)
    expect(result.paneRelay).toHaveBeenCalledOnce()
  })
  it('registers RPC while reconciliation is pending, but installs deferred delivery only after it settles', async () => {
    const gate = Promise.withResolvers<void>()
    await boot('', false, {
      reconciliation: () => gate.promise,
      inspect: async (registered, delivery) => {
        try {
          // Let the real boot entry drain its ordinary ready-service promises.
          // The reconciliation remains unresolved; this asserts ordering, not elapsed time.
          await new Promise<void>(resolve => setImmediate(resolve))
          expect(registered).toHaveBeenCalledOnce()
          expect(delivery.mock.calls.length).toBe(0)
        } finally { gate.resolve() }
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(delivery).toHaveBeenCalledOnce()
      },
    })
  })
  it('loads lifecycle state before registration and waits for update recovery only before arming maintenance', async () => {
    const order: string[] = []
    const discovery = Promise.withResolvers<void>()
    const update = Promise.withResolvers<void>()
    const updateStarted = Promise.withResolvers<void>()
    try {
      await boot('', false, {
        reconciliation: async () => {},
        registered: () => order.push('rpc'),
        lifecycle: {
          record: stage => order.push(stage),
          discover: () => { order.push('discover'); return discovery.promise },
          resume: () => { order.push('resume'); updateStarted.resolve(); return update.promise },
        },
        inspect: async () => {
          try {
            await updateStarted.promise
            expect(order).toEqual(['life', 'names', 'forks', 'proxy', 'rpc', 'sampler', 'warm', 'discover', 'resume'])
          } finally { update.resolve() }
        },
      })
      expect(order.at(-1)).toBe('maintenance:false')
    } finally { discovery.resolve() }
  })
  it('publishes archive and project removal even when a host subscriber throws', async () => {
    const f = await boot('')
    f.onSessionsGone(() => { throw new Error('subscriber failed') })
    const notified = vi.fn()
    const unsubscribe = f.onSessionsGone(notified)
    f.sessionHooks.get('session:archived')!('archived-task')
    expect(notified).toHaveBeenCalledExactlyOnceWith({ sessionId: 'archived-task' })
    unsubscribe()
    f.sessionHooks.get('project:deleted')!('removed-project')
    expect(notified).toHaveBeenCalledOnce()
    expect(f.forgetSessionStatus.mock.calls).toEqual([[{ sessionId: 'archived-task' }], [{ projectId: 'removed-project' }]])
  })

  it('checkpoints stop and error on headless hosts and also forwards all agent events to desktop apps', async () => {
    for (const desktop of [false, true]) {
      const f = await boot('', false, undefined, desktop)
      const events = [{ type: 'start', sessionId: 'started' }, { type: 'stop', sessionId: 'stopped' }, { type: 'error', sessionId: 'failed' }]
      for (const event of events) for (const tap of f.agentHooks) tap(event)
      expect(f.checkpoint.mock.calls).toEqual([['stopped'], ['failed']])
      expect(f.noteAgentEvent.mock.calls).toEqual(desktop ? events.map(event => [event]) : [])
      expect(f.notifyAppAgentsChanged.mock.calls).toEqual(desktop ? events.map(event => [event.sessionId]) : [])
    }
  })
  it('keeps a new host busy during runtime installation before any session exists', async () => {
    const result = await boot('')
    expect(result.activity()).toEqual({ busy: false, busyAgents: 0 })
    installs.markInstallStarted('claude')
    try {
      expect(result.activity()).toEqual({ busy: true, busyAgents: 0 })
      installs.markInstallStarted('codex')
      installs.markInstallEnded('claude')
      expect(result.activity()).toEqual({ busy: true, busyAgents: 0 })
    } finally {
      installs.markInstallEnded('claude')
      installs.markInstallEnded('codex')
    }
    expect(result.activity()).toEqual({ busy: false, busyAgents: 0 })
  })
  it('counts each interrupted session once across live status and admitted delivery', async () => {
    const result = await boot('')
    result.states.push({ conversationId: 'working', runtime: 'acp', status: { status: 'working', detail: 'running' } })
    result.pending.set('working', { queued: [], dispatching: [1] })
    expect(result.activity()).toEqual({ busy: true, busyAgents: 1 })
    result.pending.set('chat-ui-delivery', { queued: [2, 3], dispatching: [] })
    expect(result.activity()).toEqual({ busy: true, busyAgents: 2 })
  })
  it.each(['queued', 'dispatching'] as const)('keeps the account busy while an admitted delivery is %s', async state => {
    const result = await boot('')
    expect(result.activity()).toEqual({ busy: false, busyAgents: 0 })
    result.pending.set('scheduled-or-session-message', { queued: [], dispatching: [], [state]: [1] })
    expect(result.activity()).toEqual({ busy: true, busyAgents: 1 })
    result.pending.set('scheduled-or-session-message', { queued: [], dispatching: [] })
    expect(result.activity()).toEqual({ busy: false, busyAgents: 0 })
  })

  it.each([
    { archived: true, hold: null },
    { archived: false, hold: { reason: 'user-stop', barrier: 1 as never } },
    { archived: false, hold: { reason: 'start-failed', barrier: 1 as never, stage: 'identity', awaitsPerson: true, cause: { name: 'IdentityMissing', message: 'Needs the person' } } },
  ] satisfies Array<{ archived: boolean; hold: Hold | null }>)('does not block upgrades on an old queue held for a person or archived ($hold.reason)', async row => {
    const result = await boot('')
    result.pending.set('stopped', { queued: [1], dispatching: [], ownIds: { 1: 'stopped-row' } })
    result.lifeRows.set('stopped', row)
    expect(result.activity()).toEqual({ busy: false, busyAgents: 0 })
  })

  it.each(['interval', 'status', 'deferred'])('continues registration after %s recovery throws and projects the failure to Devices', async operation => {
    const result = await boot(operation)
    expect(result.registered).toHaveBeenCalledOnce()
    expect(result.failures).toEqual([expect.objectContaining({ message: `refused ${operation}` })])
    const info = resolveDeviceHostInfo({ GUGU_SERVER_MODE: '1', GUGU_SERVER_HOME: '/fixture', GUGU_TASK_HOST_USER_DATA: '/fixture/account' }, {
      readText: file => file.endsWith('/activity.json') ? JSON.stringify({ bootFailures: result.failures }) : null,
      uid: () => 1000,
    })
    expect(info.server_boot_failures).toEqual(result.failures)
  })
  it('boots a fresh desktop database before migrating custom model connections', async () => {
    const sqlite = new Database(':memory:')
    try {
      const requiredTables = sqlite.prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('provider_accounts', 'kv') ORDER BY name"
      ).pluck()
      expect(requiredTables.all()).toEqual([])
      const db = drizzle(sqlite, { schema })
      const migrate = vi.fn(() => migrateCustomModels(db, new Set(), new Map()))
      const result = await boot('', false, undefined, true, { initialize: () => initializeDatabase(sqlite), migrate })
      expect(requiredTables.all()).toEqual(['kv', 'provider_accounts'])
      expect(migrate).toHaveBeenCalledOnce()
      expect(result.registered).toHaveBeenCalledOnce()
    } finally {
      sqlite.close()
    }
  })
  it('retains the fatal boundary for real database initialisation failure', async () => {
    await expect(boot('', true)).rejects.toThrow('database init failed')
  })
  it('wires archive (the one gone event, deletion included) and successful task completion to the same ledger cleanup', async () => {
    const result = await boot('')
    for (const event of ['session:archived']) {
      result.sessions.record('outbox-drain', 'task', 'refused')
      result.sessionHooks.get(event)!('task')
      expect(result.sessions.snapshot()).toEqual([])
    }
    result.sessions.record('outbox-drain', 'task', 'refused')
    for (const callback of result.statusHooks) callback({ sessionId: 'task', reading: { status: 'idle', detail: 'done' } })
    expect(result.sessions.snapshot()).toEqual([])
  })
  it('clears disappeared tasks without discarding a still-existing project recovery failure', async () => {
    const result = await boot('')
    result.sessions.record('outbox-drain', 'deleted-task', 'refused')
    result.sessions.record('project-open', 'existing-project', 'project refused')
    result.rows.projects.push({ id: 'existing-project' })
    expect(result.readFailures()).toEqual([{ operation: 'project-open', taskId: 'existing-project', message: 'project refused' }])
    result.rows.projects.length = 0
    expect(result.readFailures()).toEqual([])
  })

  it('reads archived sidebar facts', async () => {
    const getSessions = vi.fn(async () => [
      { id: 'pinned', projectId: 'project', title: 'Project task', agentStatus: 'idle', isPinned: true },
      { id: 'archived', projectId: 'workspace', title: 'Archived task', lastInteractedAt: '2026-12-01T00:00:00Z' },
    ])
    const sessionPlatformModels = vi.fn(async () => new Map<string, SessionPlatformModel>([
      ['pinned', null], ['archived', { modelId: 'requested-platform' }],
    ]))
    const sessionReportedModels = vi.fn(async () => new Map<string, ReportedSessionModel>([
      ['pinned', { modelId: 'gpt-6.2-sol', source: 'harness' }],
      ['archived', { modelId: 'gugu-platform/actual-platform', source: 'gugu' }],
    ]))
    const result = await boot('', false, undefined, false, undefined, {
      getSessions,
      getProjects: async () => [],
      listSessionStates: () => ({ projects: [], sessions: [] }),
      agentIdsBySession: async () => new Map(),
      sessionPlatformModels,
      sessionReportedModels,
    })
    const facts = await result.readFacts()
    expect(facts).toEqual([
      { sessionId: 'pinned', projectId: 'project', title: 'Project task', status: { status: 'idle', detail: null }, isPinned: true, lastInteractedAt: null,
        model: { source: 'harness', id: 'gpt-6.2-sol', spawn_model_id: 'gpt-6.2-sol' } },
      { sessionId: 'archived', projectId: 'workspace', title: 'Archived task', status: null, isPinned: false, lastInteractedAt: '2026-12-01T00:00:00Z',
        model: { source: 'gugu', id: 'actual-platform', spawn_model_id: 'platform:actual-platform' } },
    ])
    expect(JSON.parse(JSON.stringify(facts))).toEqual(facts)
    expect(getSessions).toHaveBeenLastCalledWith({ includeArchived: true })
    expect(sessionPlatformModels).toHaveBeenLastCalledWith(['pinned', 'archived'])
    expect(sessionReportedModels).toHaveBeenLastCalledWith(['pinned', 'archived'])
  })

  it('distinguishes a known birth chat, no birth chat and an unknown origin in the heartbeat', async () => {
    const sessions = [
      { conversationId: 'private', bornInChatId: 'dm-source' },
      { conversationId: 'standalone', bornInChatId: null },
      { conversationId: 'unknown' },
    ]
    const result = await boot('', false, undefined, false, undefined, {
      getSessions: async () => [], getProjects: async () => [], agentIdsBySession: async () => new Map(),
      listSessionStates: () => ({ projects: [], sessions }),
    })
    const [privateTask, standalone, unknown] = result.digest(3)
    expect(standalone).toHaveProperty('bornInChatId', null)
    expect(privateTask).toHaveProperty('bornInChatId', 'dm-source')
    expect(unknown).not.toHaveProperty('bornInChatId')
  })

  it('reads a bounded digest and uses the last completed roster read without waiting for it', async () => {
    const roster = Promise.withResolvers<Map<string, string>>()
    const agentIdsBySession = vi.fn(() => roster.promise)
    const listSessionStates = vi.fn(() => ({ projects: [{ id: 'w', kind: 'workspace', name: 'Home' }], sessions: [{
      nativeInputIdentity: true, projectId: 'w', conversationId: 'task', title: 'Task', harness: 'codex',
      status: { status: 'working', detail: 'running' }, isPinned: true, isPinnedToSidebar: false, unseen: true,
    }] }))
    const result = await boot('', false, undefined, false, undefined, {
      getSessions: async () => [], getProjects: async () => [], listSessionStates, agentIdsBySession,
    })
    const [initial] = result.digest(2)
    expect(initial).toMatchObject({ conversationId: 'task', projectName: '', status: { status: 'working', detail: 'running' },
      nativeInputIdentity: true, isPinned: true, isPinnedToSidebar: false, unseen: true, parentConversationId: null,
    })
    expect(initial).not.toHaveProperty('agentUserId')
    expect(result.digest(2)).toEqual([initial])
    expect(listSessionStates).toHaveBeenLastCalledWith({ accountUserId: null }, 2, { schedules: false })
    expect(agentIdsBySession).toHaveBeenCalledOnce()
    roster.resolve(new Map([['task', 'user:agent-1']]))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(result.digest(2)).toEqual([{ ...initial, agentUserId: 'agent-1' }])
    expect(agentIdsBySession).toHaveBeenCalledTimes(2)
  })
})
