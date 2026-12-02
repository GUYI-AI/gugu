import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type * as embeddedBoot from '../../../../apps/desktop/electron/session/main/embedded-boot'

type Operations = Pick<typeof embeddedBoot,
  'openAllEmdashProjects' | 'emdashProjectName' | 'emdashProjectRoot' | 'emdashProjectOfGroup' |
  'ensureSessionpageAgentInstalled' | 'disposeSessionpageAgentSession' | 'removeSessionSchedules' |
  'emdashSessionExists' | 'emdashSessionView' | 'emdashStopSession' | 'emdashOpenSessionFile' |
  'exportEmdashRawAcpLog' | 'emdashSessionSummaries'>
const names: Array<keyof Operations> = [
  'openAllEmdashProjects', 'emdashProjectName', 'emdashProjectRoot', 'emdashProjectOfGroup',
  'ensureSessionpageAgentInstalled', 'disposeSessionpageAgentSession', 'removeSessionSchedules',
  'emdashSessionExists', 'emdashSessionView', 'emdashStopSession', 'emdashOpenSessionFile',
  'exportEmdashRawAcpLog', 'emdashSessionSummaries',
]
const directory = new URL('../../../../apps/desktop/electron/session/main/', import.meta.url)
const declarations = [
  'core/projects/host-project-operations.ts',
  'core/agents/host-agent-install.ts',
  'core/sessions/host-session-operations.ts',
  'core/automations/host-session-schedules.ts',
  'core/acp/host-session-reads.ts',
].flatMap(file => {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, directory), 'utf8'), ts.ScriptTarget.ESNext, true)
  return source.statements.filter(statement =>
    ts.isFunctionDeclaration(statement) && names.some(name => name === statement.name?.text))
    .map(statement => statement.getText(source))
})
if (declarations.length !== names.length) throw new Error('Missing session host operation declarations')
const { outputText } = ts.transpileModule(declarations.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
})

function setup() {
  const calls: string[] = []
  const session = { id: 'session', projectId: 'project', workspaceId: 'workspace', runtime: undefined }
  const startDeleting = Promise.withResolvers<void>()
  const finishDeleting = Promise.withResolvers<void>()
  const globals = {
    getProjects: vi.fn(async () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }]),
    openProject: vi.fn(async (id: string) => id === 'b'
      ? { success: false, error: 'project b' }
      : { success: true }),
    sessionBootTasks: { record: vi.fn() },
    getProjectById: vi.fn(async (id: string) => id === 'project' ? { name: 'Project', path: '/project' } : undefined),
    machineLocalProjectsOf: vi.fn(async () => ['first', 'second']),
    ensureAgentInstalled: vi.fn(async () => {}),
    toAgentProviderId: vi.fn((id: string) => 'normalized:' + id),
    pluginIdForAgentType: vi.fn((id: string) => 'plugin:' + id),
    stopExactSessionpageSession: vi.fn(async () => { calls.push('stop'); return true }),
    archiveSession: vi.fn(async () => { calls.push('archive') }),
    listAgentSchedules: vi.fn(async () => [{ id: 'first' }, { id: 'second' }]),
    automationsService: { deleteAutomation: vi.fn(async (id: string) => {
      calls.push(id)
      if (id === 'first') {
        startDeleting.resolve()
        await finishDeleting.promise
      }
    }) },
    getSessions: vi.fn(async (): Promise<Array<typeof session & { archivedAt?: string }>> => [session]),
    sessionViewOfRuntime: vi.fn((runtime: string) => runtime === 'pty' ? 'coding' : 'general'),
    runSessionAction: vi.fn(async () => 'opened'),
    getAcpRuntimeClient: vi.fn(),
    readAcpSessionSummaries: vi.fn(async () => ({ first: { sessionId: 'first' }, second: { sessionId: 'second' } })),
  }
  const exports = {} as Operations
  runInNewContext(outputText, { ...globals, exports, require: () => globals })
  return { ...globals, ...exports, session, calls, startDeleting, finishDeleting }
}

describe('embedded host operations', () => {
  it('opens registered projects and records both failure shapes after the other projects finish', async () => {
    const f = setup()
    const firstFailure = new Error('project a')
    f.openProject.mockRejectedValueOnce(firstFailure)
    await f.openAllEmdashProjects()
    expect(f.openProject.mock.calls).toEqual([['a'], ['b'], ['c']])
    expect(f.sessionBootTasks.record.mock.calls).toEqual([
      ['project-open', 'a', firstFailure], ['project-open', 'b', 'project b'],
    ])
  })

  it('returns project display facts and the first machine-owned group mapping', async () => {
    const f = setup()
    await expect(f.emdashProjectName('project')).resolves.toBe('Project')
    await expect(f.emdashProjectRoot('project')).resolves.toBe('/project')
    await expect(f.emdashProjectName('missing')).resolves.toBeNull()
    await expect(f.emdashProjectRoot('missing')).resolves.toBeNull()
    await expect(f.emdashProjectOfGroup('chat')).resolves.toBe('first')
    expect(f.machineLocalProjectsOf).toHaveBeenCalledExactlyOnceWith('chat')
  })

  it('normalizes the provider and forwards cancellation to the shared agent installer', async () => {
    const f = setup()
    const signal = new AbortController().signal
    await f.ensureSessionpageAgentInstalled('harness', signal)
    expect(f.ensureAgentInstalled).toHaveBeenCalledExactlyOnceWith('normalized:plugin:harness', signal)
  })

  it('still attempts to archive the exact agent session if stopping its transport fails', async () => {
    const f = setup()
    const input = { projectId: 'project', sessionId: 'session' }
    f.stopExactSessionpageSession.mockImplementationOnce(async () => {
      f.calls.push('stop')
      throw new Error('transport already gone')
    })
    f.archiveSession.mockImplementationOnce(async () => {
      f.calls.push('archive')
      throw new Error('archive already gone')
    })
    await expect(f.disposeSessionpageAgentSession(input)).resolves.toBeUndefined()
    expect(f.calls).toEqual(['stop', 'archive'])
    expect(f.stopExactSessionpageSession).toHaveBeenCalledExactlyOnceWith(input)
    expect(f.archiveSession).toHaveBeenCalledExactlyOnceWith('project', 'session', { skipTransportStop: true, removeSocialIdentity: false })
  })

  it('deletes a session’s scheduled items in their listed order and returns the count', async () => {
    const f = setup()
    const deleting = f.removeSessionSchedules('session')
    try {
      await f.startDeleting.promise
      expect(f.calls).toEqual(['first'])
    } finally {
      f.finishDeleting.resolve()
    }
    await expect(deleting).resolves.toBe(2)
    expect(f.calls).toEqual(['first', 'second'])
    expect(f.listAgentSchedules).toHaveBeenCalledExactlyOnceWith('session')
    f.listAgentSchedules.mockResolvedValueOnce([])
    await expect(f.removeSessionSchedules('empty')).resolves.toBe(0)
  })

  it('matches both project and session, preserving the default view for a pre-runtime row', async () => {
    const f = setup()
    const target = { projectId: 'project', sessionId: 'session' }
    await expect(f.emdashSessionExists(target)).resolves.toBe(true)
    await expect(f.emdashSessionExists({ ...target, projectId: 'other' })).resolves.toBe(false)
    await expect(f.emdashSessionView({ ...target, projectId: 'other' })).resolves.toBeNull()
    expect(f.sessionViewOfRuntime).not.toHaveBeenCalled()
    await expect(f.emdashSessionView(target)).resolves.toBe('coding')
    expect(f.sessionViewOfRuntime).toHaveBeenCalledExactlyOnceWith('pty')
  })

  it('reports missing stops and rejects a preview before routing if the original workspace is unavailable', async () => {
    const f = setup()
    const target = { projectId: 'project', sessionId: 'session' }
    f.stopExactSessionpageSession.mockResolvedValueOnce(false)
    await expect(f.emdashStopSession(target)).rejects.toThrow('no longer exists')
    await expect(f.emdashStopSession(target)).resolves.toBeUndefined()
    f.getSessions.mockResolvedValueOnce([{ ...f.session, archivedAt: 'then' }])
    await expect(f.emdashOpenSessionFile(target, 'file.md')).rejects.toThrow('映射的会话工作区尚未就绪')
    expect(f.runSessionAction).not.toHaveBeenCalled()
    await expect(f.emdashOpenSessionFile(target, 'file.md')).resolves.toBe('opened')
    expect(f.runSessionAction).toHaveBeenCalledExactlyOnceWith({ ...target, workspaceId: 'workspace' }, {
      action: 'open_in_tab', path: 'file.md', intent: 'preview',
    })
  })

  it('projects ACP summaries and preserves raw-log export success and error details', async () => {
    const f = setup()
    const exportRawAcpLog = vi.fn()
      .mockResolvedValueOnce({ success: true, data: 'raw text' })
      .mockResolvedValueOnce({ success: false, error: { type: 'not-found' } })
    f.getAcpRuntimeClient.mockResolvedValue({ exportRawAcpLog })
    await expect(f.emdashSessionSummaries()).resolves.toEqual([{ sessionId: 'first' }, { sessionId: 'second' }])
    await expect(f.exportEmdashRawAcpLog('session')).resolves.toBe('raw text')
    await expect(f.exportEmdashRawAcpLog('missing')).rejects.toThrow('session-page raw ACP export failed: not-found')
    expect(exportRawAcpLog.mock.calls).toEqual([[{ sessionId: 'session' }], [{ sessionId: 'missing' }]])
  })
})
