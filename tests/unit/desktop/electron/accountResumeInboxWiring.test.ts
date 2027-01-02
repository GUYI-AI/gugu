import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const getAuth = vi.fn<() => Promise<{ accessToken?: string } | null>>(async () => ({ accessToken: 'current' }))
  const listAgents = vi.fn(async () => [{ gugu_user_id: 'first' }, {}, { gugu_user_id: 'unread' }])
  const agentsWithInbox = vi.fn(async (_agents: string[], _token: string) => ['unread'])
  const kickInboxForAgent = vi.fn()
  const createHostResumeHandler = vi.fn((hooks: { pullUnread: () => Promise<void> }) => hooks)
  const globals = {
    state: { authProvider: { getAuth }, reconcileSessionpagePlatformOnResume: null, deviceRuntimeHost: null },
    listAgents, agentsWithInbox, kickInboxForAgent, createHostResumeHandler,
    createLogger: vi.fn(() => ({ info: vi.fn(), error: vi.fn() })),
    resumeElectronSupabaseRealtime: vi.fn(),
    dropPooledConnections: vi.fn(),
  }
  const config = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/server/account-resume-wiring.ts', import.meta.url), 'utf8')
  const helperJs = ts.transpileModule(helper, config).outputText
  const createAccountResumeHandler = runInNewContext(`${helperJs}\nexports.createAccountResumeHandler`, {
    exports: {}, require: () => globals,
  })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const resumeAccountMessaging = createAccountResumeHandler(')
  const end = source.indexOf('const recordDeviceSleep =', start)
  if (start < 0 || end < 0) throw new Error('Missing account resume inbox wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\nresumeAccountMessaging`, config)
  const hooks = runInNewContext(outputText, { ...globals, createAccountResumeHandler }) as { pullUnread: () => Promise<void> }
  return { pullUnread: hooks.pullUnread, getAuth, agentsWithInbox, kickInboxForAgent }
}

describe('desktop account resume inbox', () => {
  it('uses the live account token and pulls only the unread roster entries', async () => {
    const f = setup()
    expect(f.getAuth).not.toHaveBeenCalled()
    await f.pullUnread()
    expect(f.agentsWithInbox).toHaveBeenCalledExactlyOnceWith(['first', 'unread'], 'current')
    expect(f.kickInboxForAgent).toHaveBeenCalledExactlyOnceWith('unread', 'host-resume')
  })

  it('reports a missing login before reading unread messages', async () => {
    const f = setup()
    f.getAuth.mockResolvedValueOnce(null)
    await expect(f.pullUnread()).rejects.toThrow('host-resume: the roster inbox cannot be read while signed out')
    expect(f.agentsWithInbox).not.toHaveBeenCalled()
    expect(f.kickInboxForAgent).not.toHaveBeenCalled()
  })
})
