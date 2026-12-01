import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const identity = new Map([['sender', { guguNumber: 321 }]])
  const resolveGuguIdsForInbox = vi.fn<() => Promise<typeof identity>>().mockResolvedValue(identity)
  const auth = { userId: 'owner', accessToken: 'current' }
  const resolveSessionpageSessionPeers = vi.fn((_ports: {
    listRoster: () => unknown; ownerUserId: string; sessionId?: string;
    lookupIdentities: (ids: string[]) => unknown; listSessionFacts: () => unknown
  }) => ['peer'])
  const warn = vi.fn()
  const globals = {
    resolveGuguIdsForInbox, resolveSessionpageSessionPeers, loadSessionpageCanonicalAgentIdentities: vi.fn(),
    listAgents: vi.fn(() => ['roster']), process: { env: {} },
    createLogger: () => ({ warn }), Error,
  }
  const emdash = { emdashSessionpageSessionFacts: vi.fn(() => ['session-fact']) }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('async function localSessionPeers(')
  const end = source.indexOf('/**\n * 起会话时那一侧', start)
  if (start < 0 || end < 0) throw new Error('Missing session identity lookup wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({ localSessionPeers, envelopeSenderIdentities })`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const ports = runInNewContext(outputText, globals) as {
    localSessionPeers: (bridge: typeof emdash, account: typeof auth, target?: string) => Promise<unknown>
    envelopeSenderIdentities: (sender: string, token?: string) => Promise<typeof identity>
  }
  return { ...globals, emdash, auth, ports, identity, warn }
}

describe('desktop session identity lookup wiring', () => {
  it('qualifies peers by account, includes guest rows and scopes canonical lookups to a session', async () => {
    const f = setup()
    expect(await f.ports.localSessionPeers(f.emdash, f.auth, 'session')).toEqual(['peer'])
    const [ports] = f.resolveSessionpageSessionPeers.mock.calls[0]
    expect(ports.ownerUserId).toBe('owner')
    expect(ports.sessionId).toBe('session')
    expect(ports.listRoster()).toEqual(['roster'])
    expect(f.listAgents).toHaveBeenCalledExactlyOnceWith(f.process.env, { includeGuests: true })
    expect(ports.listSessionFacts()).toEqual(['session-fact'])
    ports.lookupIdentities(['agent'])
    expect(f.loadSessionpageCanonicalAgentIdentities).toHaveBeenCalledExactlyOnceWith(f.auth, ['agent'], true)
    await f.ports.localSessionPeers(f.emdash, f.auth)
    f.resolveSessionpageSessionPeers.mock.calls[1][0].lookupIdentities(['agent'])
    expect(f.loadSessionpageCanonicalAgentIdentities).toHaveBeenLastCalledWith(f.auth, ['agent'], false)
  })

  it('keeps delivering with no display identity on lookup failure', async () => {
    const f = setup()
    expect(await f.ports.envelopeSenderIdentities('sender', 'token')).toBe(f.identity)
    expect(f.resolveGuguIdsForInbox).toHaveBeenCalledExactlyOnceWith(['sender'], 'token')
    f.resolveGuguIdsForInbox.mockRejectedValueOnce(new Error('offline'))
    await expect(f.ports.envelopeSenderIdentities('sender')).resolves.toEqual(new Map())
    expect(f.warn).toHaveBeenCalledExactlyOnceWith(
      { senderUserId: 'sender', err: 'offline' },
      'envelope sender identity lookup failed; delivering with from_id only',
    )
  })
})
