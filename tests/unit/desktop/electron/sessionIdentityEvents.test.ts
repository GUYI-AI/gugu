import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import {
  sessionpageAgentProvisionedEvent, sessionpageBirthGroupJoinEvent,
} from '../../../../apps/desktop/src/session/shared/lib/ipc/sessionpage-identity-contract'

type Provisioned = { sessionId: string; agentUserId: string; displayName: string }
type BirthJoin = { sessionId: string; join: { status: string } }
type Renamed = { sessionId: string; agentUserId: string; displayName: string }

function loadIdentityWiring() {
  const emitSessionHostEvent = vi.fn()
  const bridge = { emitSessionHostEvent }
  const state = { bridge: bridge as typeof bridge | null }
  const onSessionpageAgentProvisioned = vi.fn<(_listener: (event: Provisioned) => void) => void>()
  const onSessionpageBirthGroupJoin = vi.fn<(_listener: (event: BirthJoin) => void) => void>()
  const globals = {
    onSessionpageAgentProvisioned,
    onSessionpageBirthGroupJoin,
    sessionpageAgentProvisionedEvent,
    sessionpageBirthGroupJoinEvent,
    onSessionpageSessionLive: vi.fn(),
    deferAgentRenameNotice: vi.fn(),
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
      emdashBridge: () => state.bridge,
      onSessionpageSessionLive: globals.onSessionpageSessionLive,
    },
  }) as { tellRenamedAgentsSession: (event: Renamed) => void }
  return {
    tellRenamedAgentsSession, emitSessionHostEvent, state, ...globals,
    provisioned: onSessionpageAgentProvisioned.mock.calls[0]![0],
    birthJoin: onSessionpageBirthGroupJoin.mock.calls[0]![0],
  }
}

describe('session identity event wiring', () => {
  it('publishes the shell identity before retrying delivery', () => {
    const f = loadIdentityWiring()
    f.provisioned({ sessionId: 'session', agentUserId: 'agent', displayName: 'New' })
    const payload = { conversationId: 'session', agentUserId: 'agent', displayName: 'New' }
    expect(f.emitSessionHostEvent).toHaveBeenCalledExactlyOnceWith(sessionpageAgentProvisionedEvent, payload)
    expect(f.emitSessionHostEvent).toHaveBeenCalledBefore(f.onSessionpageSessionLive)
    expect(f.onSessionpageSessionLive).toHaveBeenCalledExactlyOnceWith('agent', 'session')
  })

  it('publishes birth group updates on the session host bus, with the current bridge', () => {
    const f = loadIdentityWiring()
    const join = { status: 'failed' }
    f.birthJoin({ sessionId: 'session', join })
    expect(f.emitSessionHostEvent).toHaveBeenCalledExactlyOnceWith(sessionpageBirthGroupJoinEvent, { conversationId: 'session', join })
    f.state.bridge = null
    f.birthJoin({ sessionId: 'session', join: { status: 'joined' } })
    expect(f.emitSessionHostEvent).toHaveBeenCalledOnce()
  })

  it('keeps a manual rename for the agent session\'s next turn', () => {
    const f = loadIdentityWiring()
    const event = { sessionId: 'session', agentUserId: 'agent', displayName: 'Renamed' }
    f.tellRenamedAgentsSession(event)
    expect(f.deferAgentRenameNotice).toHaveBeenCalledExactlyOnceWith(event)
  })
})
