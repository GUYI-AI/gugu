import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import {
  sessionpageAgentProvisionedEvent, sessionpageBirthGroupJoinEvent,
} from '../../../../apps/desktop/src/session/shared/lib/ipc/sessionpage-identity-contract'

type Provisioned = { sessionId: string; agentUserId: string; displayName: string; renamedFrom?: string }
type BirthJoin = { sessionId: string; join: { status: string } }
type Renamed = { agentUserId: string; displayName: string }

function loadIdentityWiring() {
  const send = vi.fn()
  const announceEmdashSession = vi.fn(async () => ({ delivered: true }))
  const broadcastDeviceSessionHostEvent = vi.fn()
  const bridge = { announceEmdashSession, broadcastDeviceSessionHostEvent }
  const state = { bridge: bridge as typeof bridge | null }
  const onSessionpageAgentProvisioned = vi.fn<(_listener: (event: Provisioned) => void) => void>()
  const onSessionpageBirthGroupJoin = vi.fn<(_listener: (event: BirthJoin) => void) => void>()
  const localDelivery = {}
  const globals = {
    onSessionpageAgentProvisioned,
    onSessionpageBirthGroupJoin,
    sessionpageAgentProvisionedEvent,
    sessionpageBirthGroupJoinEvent,
    loadEmdashBridge: () => state.bridge,
    onSessionpageSessionLive: vi.fn(),
    getSessionpageLocalDelivery: () => localDelivery,
    sessionpageRenameAnnouncement: vi.fn((event: Provisioned) => event),
    tellAgentItWasRenamed: vi.fn(async () => 'delivered'),
    createLogger: () => ({ info: vi.fn(), warn: vi.fn() }),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/session-identity-events.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const { tellRenamedAgentsSession } = runInNewContext(`${outputText}\nexports.installSessionIdentityEvents(options)`, {
    require: () => globals,
    exports: {},
    options: {
      sendToWindow: send,
      emdashBridge: () => state.bridge,
      loadEmdashBridge: globals.loadEmdashBridge,
      getSessionpageLocalDelivery: globals.getSessionpageLocalDelivery,
      onSessionpageSessionLive: globals.onSessionpageSessionLive,
    },
  }) as { tellRenamedAgentsSession: (event: Renamed) => void }
  return {
    tellRenamedAgentsSession, send, announceEmdashSession, broadcastDeviceSessionHostEvent, localDelivery, state, ...globals,
    provisioned: onSessionpageAgentProvisioned.mock.calls[0]![0],
    birthJoin: onSessionpageBirthGroupJoin.mock.calls[0]![0],
  }
}

describe('session identity event wiring', () => {
  it('publishes the shell identity before announcing a taken name and retrying delivery', () => {
    const f = loadIdentityWiring()
    const event = { sessionId: 'session', agentUserId: 'agent', displayName: 'New', renamedFrom: 'Old' }
    f.provisioned(event)
    const payload = { conversationId: 'session', agentUserId: 'agent', displayName: 'New' }
    expect(f.send).toHaveBeenCalledExactlyOnceWith(sessionpageAgentProvisionedEvent.name, payload)
    expect(f.broadcastDeviceSessionHostEvent).toHaveBeenCalledExactlyOnceWith(sessionpageAgentProvisionedEvent.name, payload)
    expect(f.send).toHaveBeenCalledBefore(f.broadcastDeviceSessionHostEvent)
    expect(f.broadcastDeviceSessionHostEvent).toHaveBeenCalledBefore(f.announceEmdashSession)
    expect(f.announceEmdashSession).toHaveBeenCalledWith({ ...event, previousName: 'Old' })
    expect(f.announceEmdashSession).toHaveBeenCalledBefore(f.onSessionpageSessionLive)
    expect(f.onSessionpageSessionLive).toHaveBeenCalledExactlyOnceWith('agent', 'session')
  })

  it('publishes birth group updates to the local and remote shells, with the current bridge', () => {
    const f = loadIdentityWiring()
    const join = { status: 'failed' }
    f.birthJoin({ sessionId: 'session', join })
    const event = sessionpageBirthGroupJoinEvent.name
    expect(f.send).toHaveBeenCalledExactlyOnceWith(event, { conversationId: 'session', join })
    expect(f.broadcastDeviceSessionHostEvent).toHaveBeenCalledExactlyOnceWith(event, { conversationId: 'session', join })
    f.state.bridge = null
    f.birthJoin({ sessionId: 'session', join: { status: 'joined' } })
    expect(f.send).toHaveBeenCalledTimes(2)
    expect(f.broadcastDeviceSessionHostEvent).toHaveBeenCalledOnce()
  })

  it('tells the agent about a manual rename through the same local delivery', () => {
    const f = loadIdentityWiring()
    const event = { agentUserId: 'agent', displayName: 'Renamed' }
    f.tellRenamedAgentsSession(event)
    expect(f.tellAgentItWasRenamed).toHaveBeenCalledExactlyOnceWith(f.localDelivery, event)
    expect(f.announceEmdashSession).not.toHaveBeenCalled()
  })
})
