import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type LiveEvent = { guguAgentUserId: string; sessionId: string }
type AgentStatus = { reading?: { running: boolean } }

function setup() {
  const emdash = { setLocalSessionDeliveryBridge: vi.fn(), markDeliveryLive: vi.fn(), failDeliveryLive: vi.fn() }
  const createLocalSessionDeliveryBridge = vi.fn(() => ({ label: 'bridge' }))
  const withSessionLiveInboxKick = vi.fn((_bridge: unknown, _live: (agentId: string, sessionId: string) => void) => 'wrapped')
  const codexAppServerRegistry = { setLiveHooks: vi.fn((_hooks: { onLive: (event: LiveEvent) => void }) => {}) }
  const opencodeServeAttachSessionDelivery = { setLiveHooks: vi.fn((_hooks: { onLive: (event: LiveEvent) => void }) => {}) }
  const droidDaemonSessionDelivery = { setLiveHooks: vi.fn((_hooks: { onLive: (event: LiveEvent) => void }) => {}) }
  const claudeSessionDelivery = {
    setLiveHooks: vi.fn((_hooks: { onLive: (event: LiveEvent) => void; onOverdue: (event: LiveEvent, detail: unknown) => void }) => {}),
  }
  const agentStatusFeed = {
    subscribe: vi.fn((_listener: (id: string, entry: AgentStatus | null, previous: AgentStatus | null, version: number) => void) => {}),
  }
  const send = vi.fn()
  let mainWindow: { webContents: { send: typeof send } } | undefined = { webContents: { send } }
  const onSessionpageSessionLive = vi.fn()
  const kickInboxForAgent = vi.fn()
  const error = vi.fn()
  const createLogger = vi.fn(() => ({ error }))
  const globals = {
    emdash, createLocalSessionDeliveryBridge, withSessionLiveInboxKick, codexAppServerRegistry,
    opencodeServeAttachSessionDelivery, droidDaemonSessionDelivery,
    claudeSessionDelivery, agentStatusFeed, get mainWindow() { return mainWindow },
    onSessionpageSessionLive, kickInboxForAgent, createLogger,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const liveStart = source.indexOf('installLocalSessionLiveHooks(emdash,')
  const liveEnd = source.indexOf('const bootOwnerWithin =', liveStart)
  const statusStart = source.indexOf('subscribeToLocalSessionStatus(', liveEnd)
  const statusEnd = source.indexOf('installSessionLifeSourceHost(', statusStart)
  if ([liveStart, liveEnd, statusStart, statusEnd].some(offset => offset < 0)) throw new Error('Missing delivery lifecycle wiring')
  const { outputText } = ts.transpileModule(source.slice(liveStart, liveEnd) + source.slice(statusStart, statusEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-delivery-lifecycle.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const hooks = runInNewContext(`${helperJs}\nexports`, { exports: {}, require: () => globals })
  runInNewContext(outputText, Object.assign(globals, hooks, { state: globals }))
  return {
    ...globals, error, send, closeWindow: () => { mainWindow = undefined },
    localLive: withSessionLiveInboxKick.mock.calls[0][1],
    codex: codexAppServerRegistry.setLiveHooks.mock.calls[0][0],
    opencode: opencodeServeAttachSessionDelivery.setLiveHooks.mock.calls[0][0],
    droid: droidDaemonSessionDelivery.setLiveHooks.mock.calls[0][0],
    claude: claudeSessionDelivery.setLiveHooks.mock.calls[0][0],
    status: agentStatusFeed.subscribe.mock.calls[0][0],
  }
}

describe('desktop delivery lifecycle wiring', () => {
  it('installs the shared bridge before the native provider readiness hooks', () => {
    const f = setup()
    expect(f.emdash.setLocalSessionDeliveryBridge).toHaveBeenCalledExactlyOnceWith('wrapped')
    expect(f.emdash.setLocalSessionDeliveryBridge.mock.invocationCallOrder[0])
      .toBeLessThan(f.codexAppServerRegistry.setLiveHooks.mock.invocationCallOrder[0])
    expect(f.codexAppServerRegistry.setLiveHooks.mock.invocationCallOrder[0])
      .toBeLessThan(f.claudeSessionDelivery.setLiveHooks.mock.invocationCallOrder[0])
    f.localLive('a', 'local')
    f.codex.onLive({ guguAgentUserId: 'a', sessionId: 'codex' })
    f.opencode.onLive({ guguAgentUserId: 'a', sessionId: 'opencode' })
    f.droid.onLive({ guguAgentUserId: 'a', sessionId: 'droid' })
    f.claude.onLive({ guguAgentUserId: 'a', sessionId: 'claude' })
    expect(f.onSessionpageSessionLive.mock.calls)
      .toEqual([['a', 'local'], ['a', 'codex'], ['a', 'opencode'], ['a', 'droid'], ['a', 'claude']])
    // The same edges are what a terminal session's channel stage waits for in session-life.
    expect(f.emdash.markDeliveryLive.mock.calls).toEqual([['local'], ['codex'], ['opencode'], ['droid'], ['claude']])
  })

  it('reports a Claude readiness timeout before retrying pending delivery', () => {
    const f = setup()
    f.claude.onOverdue({ guguAgentUserId: 'a', sessionId: 's' }, { stage: 'tools' })
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('sessionpage/deliver')
    expect(f.error).toHaveBeenCalledExactlyOnceWith({ sessionId: 's', agentUserId: 'a', stage: 'tools' },
      'claude TUI gugu MCP readiness overdue: pending deliveries to this session now fail loud')
    expect(f.onSessionpageSessionLive).toHaveBeenCalledExactlyOnceWith('a', 's', 'ready-overdue')
    // The channel will not come up: a waiting channel stage fails with it, and nothing marks it live.
    expect(f.emdash.failDeliveryLive).toHaveBeenCalledExactlyOnceWith('s',
      expect.objectContaining({ message: 'The agent never brought up its gugu tools, so it cannot take messages' }))
    expect(f.emdash.markDeliveryLive).not.toHaveBeenCalled()
    expect(f.error.mock.invocationCallOrder[0]).toBeLessThan(f.onSessionpageSessionLive.mock.invocationCallOrder[0])
  })

  it('publishes status before kicking the inbox only when a present agent stops', () => {
    const f = setup()
    const running = { reading: { running: true } }
    const stopped = { reading: { running: false } }
    f.status('a', running, null, 1)
    f.status('a', null, running, 2)
    f.status('a', stopped, running, 3)
    f.status('a', stopped, stopped, 4)
    expect(f.send).toHaveBeenNthCalledWith(3, 'agent-status-feed', { agentUserId: 'a', entry: stopped, version: 3 })
    expect(f.kickInboxForAgent).toHaveBeenCalledExactlyOnceWith('a', 'agent-stopped')
    expect(f.send.mock.invocationCallOrder[2]).toBeLessThan(f.kickInboxForAgent.mock.invocationCallOrder[0])
    f.closeWindow()
    f.status('b', stopped, running, 5)
    expect(f.send).toHaveBeenCalledTimes(4)
    expect(f.kickInboxForAgent).toHaveBeenLastCalledWith('b', 'agent-stopped')
  })
})
