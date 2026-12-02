import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type {
  SessionpageAgentSessionStartInput,
  startSessionpageAgentSession,
} from '../../../../apps/desktop/electron/session/main/embedded-boot'

function setup() {
  const order: string[] = []
  const record = (key: string) => () => { order.push(key) }
  const session = { id: 'session-1', projectId: 'project-1', runtime: 'acp', providerId: 'provider' }
  const release = vi.fn(record('release'))
  const globals = {
    log: { info: vi.fn(), error: vi.fn() },
    claimIdentityCreation: vi.fn(() => { order.push('claim'); return release }),
    randomUUID: () => session.id,
    projectManager: { getProject: vi.fn(() => ({})) },
    resolveAgentSessionProject: vi.fn(async () => ({ id: session.projectId, repositoryWorkspaceId: 'workspace-1' })),
    resolveAssistantSessionWorkspace: vi.fn(async () => null),
    pluginIdForAgentType: (type: string) => type,
    toAgentProviderId: () => session.providerId,
    getPlugin: () => ({ capabilities: { prompt: { startupDelivery: 'delivery-bridge' } } }),
    getSessions: vi.fn(async () => [session]),
    resolveCreateModelChoice: vi.fn(async () => null),
    UNATTENDED_SESSION_PERMISSION_MODE: 'unattended',
    assertNoDeliveryEnvelopeInPersistedText: vi.fn(),
    providerConsumesStartupPrompt: () => false,
    persistedWorkspacePath: () => '/session/workspace',
    resolveSession: () => ({ sessionPath: '/session/mounted' }),
    sessionService: { ensureSessionMounted: vi.fn(async () => { order.push('mount') }) },
    sessionLife: () => ({ start: vi.fn(record('resume')) }),
    bindIdentityThenCreate: async (bind: () => Promise<void>, create: () => Promise<unknown>, unbind: () => void) => {
      await bind()
      try {
        return await create()
      } catch (error) {
        unbind()
        throw error
      }
    },
    attachAgentToSession: vi.fn(async () => { order.push('attach'); return session }),
    unbindSessionAgent: vi.fn(record('unbind')),
    rollbackAgentSessionStartup: vi.fn(async () => { order.push('rollback') }),
    admitCreationTurns: vi.fn(async (_input: unknown) => { order.push('admit') }),
    process: { env: {} },
  }
  const provision = vi.fn(async (_input: unknown) => {
    order.push('provision')
    return { guguAgentUserId: 'agent-1', chatId: 'chat-1', created: true }
  })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const logStart = source.indexOf('const agentSessionLog = {')
  const logEnd = source.indexOf('\n}', logStart) + 2
  const start = source.indexOf('export async function startSessionpageAgentSession(')
  const end = source.indexOf('export async function disposeSessionpageAgentSession(', start)
  if (logStart < 0 || start < 0 || end < 0) throw new Error('Missing session host agent startup')
  const exports = {} as { startSessionpageAgentSession: typeof startSessionpageAgentSession }
  const { outputText } = ts.transpileModule(source.slice(logStart, logEnd) + '\n' + source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(outputText, { ...globals, exports })
  const controller = new AbortController()
  const startAgent = (overrides: Partial<SessionpageAgentSessionStartInput> = {}) =>
    exports.startSessionpageAgentSession({
      agentUserId: 'agent-1', displayName: 'Agent', agentType: 'example', projectPath: '/session',
      chatId: 'chat-1', signal: controller.signal, ...overrides,
    }, provision)
  return { ...globals, provision, startAgent, session, order, controller }
}

describe('embedded session host agent startup', () => {
  it('binds the identity before attaching a new session and admits the first message afterward', async () => {
    const f = setup()
    await expect(f.startAgent({ initialText: ' hello ', initialPrompt: 'deliver' })).resolves.toMatchObject({
      guguAgentUserId: 'agent-1', sessionId: f.session.id, projectId: f.session.projectId,
    })
    expect(f.order).toEqual(['claim', 'provision', 'attach', 'admit', 'release'])
    expect(f.provision).toHaveBeenCalledWith(expect.objectContaining({ projectPath: '/session/workspace', sessionId: f.session.id }))
    expect(f.attachAgentToSession).toHaveBeenCalledWith(expect.objectContaining({
      origin: { kind: 'create', firstUtterance: 'hello' }, permissionMode: 'unattended',
    }))
    expect(f.admitCreationTurns).toHaveBeenCalledWith(expect.objectContaining({
      initialQueue: [{ text: 'deliver', origin: 'communication' }],
    }))
  })

  it('rejects a stale binding before mounting, provisioning or admitting a turn', async () => {
    const f = setup()
    f.getSessions.mockResolvedValueOnce([{ ...f.session, projectId: 'other-project' }])
    await expect(f.startAgent({ existingSessionId: f.session.id })).rejects.toThrow('cannot resume its bound task')
    expect(f.order).toEqual(['claim', 'release'])
  })

  it('cleans up a failed new attachment and releases the identity claim', async () => {
    const f = setup()
    const failure = new Error('attachment failed')
    f.attachAgentToSession.mockRejectedValueOnce(failure)
    await expect(f.startAgent()).rejects.toBe(failure)
    expect(f.order).toEqual(['claim', 'provision', 'unbind', 'rollback', 'release'])
    expect(f.rollbackAgentSessionStartup).toHaveBeenCalledExactlyOnceWith({
      projectId: f.session.projectId, sessionId: f.session.id, created: true, started: false,
    })
  })

  it('releases the identity claim when cancelled before resolving a workspace', async () => {
    const f = setup()
    const reason = new Error('cancelled')
    f.controller.abort(reason)
    await expect(f.startAgent()).rejects.toBe(reason)
    expect(f.order).toEqual(['claim', 'release'])
    expect(f.resolveAgentSessionProject).not.toHaveBeenCalled()
  })
})
