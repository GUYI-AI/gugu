import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type {
  emdashLibraryMcpForSession,
  emdashLibrarySkillsForSession,
  emdashSessionProvisionInput,
} from '../../../../apps/desktop/electron/session/main/embedded-boot'

function setup() {
  const session = {
    id: 'session', projectId: 'project', workspaceId: 'workspace', providerId: 'provider',
    runtime: 'acp', agentDisplayName: 'Agent Title', libraryMcp: ['existing', 'missing'],
  }
  const capability = { transport: 'native' }
  const target = { sessionId: session.id, projectId: session.projectId }
  const workspaceRows = vi.fn(async () => [{ path: '/project/workspace' }])
  const globals = {
    getSessions: vi.fn(async (_options?: { includeArchived?: boolean }) => [session]),
    workspacesTable: { id: 'id', path: 'path' },
    db: { select: () => ({ from: () => ({ where: () => ({ limit: workspaceRows }) }) }) },
    eq: vi.fn(),
    mcpLibraryService: { selected: vi.fn(async (_names: string[]) => ({ servers: [{ name: 'existing' }], missing: ['missing'] })) },
    pluginRegistry: { get: () => ({ capabilities: { sessionBundle: capability } }) },
    sessionMcpDeliveryOn: vi.fn(() => ({ channel: 'stdio' as string | null })),
    mcpService: { listForAgent: vi.fn(async () => [{ name: 'existing' }]) },
    planLibraryMcpDelivery: vi.fn((_input: { own: ReadonlySet<string> }) => ({ servers: [], leftOut: [] })),
    LIBRARY_SKILL_EXTENSION_ID: 'skills-id',
    skillLibraryService: { forSession: vi.fn(async () => ({ skills: [{ name: 'Skill', description: 'Description', dir: '/skills' }] })) },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const start = source.indexOf('export type EmdashSessionProvisionInput =')
  const end = source.indexOf('/**\n * Exact session-page conversation lookup', start)
  if (start < 0 || end < 0) throw new Error('Missing embedded session capability lookup')
  const exports = {} as {
    emdashSessionProvisionInput: typeof emdashSessionProvisionInput
    emdashLibraryMcpForSession: typeof emdashLibraryMcpForSession
    emdashLibrarySkillsForSession: typeof emdashLibrarySkillsForSession
  }
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(outputText, { ...globals, exports })
  return { ...globals, ...exports, target, session, capability, workspaceRows }
}

describe('embedded session host capability lookup', () => {
  it('selects the exact project and session and preserves the provision title and archived option', async () => {
    const f = setup()
    await expect(f.emdashSessionProvisionInput({ ...f.target, projectId: 'other-project' })).resolves.toBeNull()
    expect(f.workspaceRows).not.toHaveBeenCalled()
    const options = { includeArchived: true }
    await expect(f.emdashSessionProvisionInput(f.target, options)).resolves.toEqual({
      ...f.target, surface: 'acp', providerId: 'provider', cwd: '/project/workspace', displayName: 'Agent Title',
    })
    expect(f.getSessions).toHaveBeenLastCalledWith(options)
    f.workspaceRows.mockResolvedValueOnce([])
    await expect(f.emdashSessionProvisionInput(f.target)).rejects.toThrow('Session workspace path is not ready')
  })

  it('reads the session-specific MCP inventory only for a supported delivery channel', async () => {
    const f = setup()
    await f.emdashLibraryMcpForSession(f.session.id)
    expect(f.mcpLibraryService.selected).toHaveBeenCalledExactlyOnceWith(f.session.libraryMcp)
    expect(f.sessionMcpDeliveryOn).toHaveBeenCalledExactlyOnceWith(f.capability, 'acp')
    expect(f.mcpService.listForAgent).toHaveBeenCalledExactlyOnceWith(f.session.providerId, '/project/workspace')
    expect(f.planLibraryMcpDelivery).toHaveBeenCalledWith(expect.objectContaining({ missing: ['missing'], own: expect.anything() }))
    expect([...f.planLibraryMcpDelivery.mock.calls[0][0].own]).toEqual(['existing'])
    f.sessionMcpDeliveryOn.mockReturnValueOnce({ channel: null })
    await f.emdashLibraryMcpForSession(f.session.id)
    expect(f.mcpService.listForAgent).toHaveBeenCalledOnce()
  })

  it('reports skills from the same workspace and skips both libraries for an unknown session', async () => {
    const f = setup()
    await expect(f.emdashLibraryMcpForSession('missing')).resolves.toEqual({ servers: [], leftOut: [] })
    await expect(f.emdashLibrarySkillsForSession('missing')).resolves.toEqual([])
    expect(f.mcpLibraryService.selected).not.toHaveBeenCalled()
    expect(f.skillLibraryService.forSession).not.toHaveBeenCalled()
    await expect(f.emdashLibrarySkillsForSession(f.session.id)).resolves.toEqual([
      { extensionId: 'skills-id', name: 'Skill', description: 'Description', dir: '/skills' },
    ])
    expect(f.skillLibraryService.forSession).toHaveBeenCalledExactlyOnceWith(f.session.providerId, '/project/workspace')
  })
})
