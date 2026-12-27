import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Row = { state: string; sources: { agentUserId: string }[] }

function install() {
  const emdash = { setSessionLifeSourceHost: vi.fn() }
  const emdashAgentRegistry = { setBridge: vi.fn(), settleInbox: vi.fn() }
  const deps = { accessToken: 'current' }
  const markInboxRowsRead = vi.fn(async () => {})
  const discloseInboxRowsFailed = vi.fn(async () => ({ reported: true }))
  const settleInboxRowsOnCursor = vi.fn(async () => {})
  const settleSessionLifeSources = vi.fn(async (
    rows: Row[], settle: (agent: string, sources: Row['sources'], context: typeof deps) => Promise<void>,
  ) => {
    const sourcesByAgent = new Map<string, Row['sources']>()
    for (const row of rows) {
      for (const source of row.sources) {
        const sources = sourcesByAgent.get(source.agentUserId) ?? []
        sources.push(source)
        sourcesByAgent.set(source.agentUserId, sources)
      }
    }
    for (const [agent, sources] of sourcesByAgent) await settle(agent, sources, deps)
  })
  class DisclosedFailure extends Error {
    constructor(readonly cause: object, readonly disclosure: object) { super('disclosed failure') }
  }
  const globals = {
    emdash, emdashAgentRegistry, markInboxRowsRead, discloseInboxRowsFailed, settleInboxRowsOnCursor, settleSessionLifeSources, DisclosedFailure,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    installSessionLifeSourceHost(emdash,')
  const end = source.indexOf('    // @@@sessionpage TASKPAGE-FUSION — re-map', start)
  if (start < 0 || end < 0) throw new Error('Missing session-life source wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/life-source-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const installSessionLifeSourceHost = runInNewContext(`${helperJs}\nexports.installSessionLifeSourceHost`, {
    exports: {}, require: () => globals,
  })
  runInNewContext(outputText, { ...globals, installSessionLifeSourceHost })
  const host = emdash.setSessionLifeSourceHost.mock.calls[0][0]
  return { host, ...globals, deps }
}

const row = (state: string, ...agents: string[]): Row => ({
  state, sources: agents.map(agentUserId => ({ agentUserId })),
})

describe('session-life source wiring', () => {
  it('settles accepted delivery before marking its source rows read', async () => {
    const f = install()
    const accepted = row('accepted', 'a')
    expect(f.emdashAgentRegistry.setBridge).toHaveBeenCalledExactlyOnceWith(f.emdash)
    await f.host.markRead(accepted)
    expect(f.emdashAgentRegistry.settleInbox).toHaveBeenCalledExactlyOnceWith([accepted])
    expect(f.markInboxRowsRead).toHaveBeenCalledExactlyOnceWith('a', accepted.sources, f.deps)
    expect(f.emdashAgentRegistry.settleInbox.mock.invocationCallOrder[0]).toBeLessThan(f.markInboxRowsRead.mock.invocationCallOrder[0])
  })

  it('hands a person-only refusal on with the rows that stay queued', async () => {
    const f = install()
    const queued = row('queued', 'c')
    const refusal = { said: 'needs a membership', reason: 'modelUnavailable' }
    await f.host.reportFailure([queued], { message: 'gugu-models:membership-required', data: refusal })
    expect(f.discloseInboxRowsFailed).toHaveBeenCalledExactlyOnceWith('c', queued.sources, f.deps, { kind: 'retained', refusal })
    expect(f.emdashAgentRegistry.settleInbox).not.toHaveBeenCalled()
  })

  it('discloses failed, unknown and retained rows in order and settles only final outcomes', async () => {
    const f = install()
    const cause = { message: 'runtime error' }
    const failed = row('failed', 'a', 'b')
    const unknown = row('unknown', 'a')
    const queued = row('queued', 'c')
    await f.host.reportFailure([queued, unknown, failed], cause)
    expect(f.discloseInboxRowsFailed.mock.calls).toEqual([
      ['a', [failed.sources[0]], f.deps, { kind: 'failed', cause }],
      ['b', [failed.sources[1]], f.deps, { kind: 'failed', cause }],
      ['a', unknown.sources, f.deps, { kind: 'unknown' }],
      ['c', queued.sources, f.deps, { kind: 'retained' }],
    ])
    expect(f.emdashAgentRegistry.settleInbox.mock.calls.map(([rows]) => rows)).toEqual([[failed], [failed], [unknown]])
    for (const [, failure] of f.emdashAgentRegistry.settleInbox.mock.calls) {
      expect(failure).toBeInstanceOf(f.DisclosedFailure)
      expect(failure).toMatchObject({ cause, disclosure: { reported: true } })
    }
  })

  it('settles a let-go row on the cursor without telling its chats again', async () => {
    const f = install()
    const failed = row('failed', 'a')
    await f.host.letGo(failed)
    expect(f.settleInboxRowsOnCursor).toHaveBeenCalledExactlyOnceWith('a', failed.sources, f.deps)
    expect(f.discloseInboxRowsFailed).not.toHaveBeenCalled()
    expect(f.emdashAgentRegistry.settleInbox).not.toHaveBeenCalled()
  })

  it('discloses turn failure without reopening accepted delivery', async () => {
    const f = install()
    const accepted = row('accepted', 'b')
    const cause = new Error('turn error')
    await f.host.reportTurnFailure(accepted, cause)
    expect(f.discloseInboxRowsFailed).toHaveBeenCalledExactlyOnceWith('b', accepted.sources, f.deps, { kind: 'turnFailed', cause })
    expect(f.emdashAgentRegistry.settleInbox).not.toHaveBeenCalled()
  })
})
