import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { cacheString } from '../../../../apps/desktop/electron/sessionpage/roster-cache'

function setup() {
  const registerExistingSessionpageAgents = vi.fn(async () => 2)
  const unregisterForeignSessionpageAgents = vi.fn(async () => 1)
  const settleSessionOwners = vi.fn(async () => {})
  const bootOwnerWithin = vi.fn(async (_ms: number): Promise<string | null> => 'owner')
  const kickInboxForAgent = vi.fn()
  const agents = [
    { gugu_user_id: 'agent', cache: { session: 'task' }, owner: 'owner' },
    { gugu_user_id: 'legacy', cache: {}, owner: null },
    { gugu_user_id: 'foreign', cache: { session: 'other' }, owner: 'other' },
    { gugu_user_id: null, cache: {}, owner: 'owner' },
  ]
  const listAgents = vi.fn(async () => agents)
  const agentsForOwner = (rows: typeof agents, owner: string | null) =>
    rows.filter(row => row.owner === null || row.owner === owner)
  const startSessionpageAgentRehydration = vi.fn()
  const logger = { info: vi.fn(), warn: vi.fn() }
  const console = { log: vi.fn(), warn: vi.fn() }
  const env = {}
  const sessionBootTasks = {
    runSync: vi.fn((_name: string, _id: string, run: () => void) => run()),
  }
  const globals = {
    registerExistingSessionpageAgents, unregisterForeignSessionpageAgents, settleSessionOwners, bootOwnerWithin,
    kickInboxForAgent, listAgents, agentsForOwner, startSessionpageAgentRehydration,
    createLogger: () => logger, bootRosterLog: console, process: { env }, emdash: { sessionBootTasks },
    cacheString,
    SESSION_CACHE_KEY: 'session',
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    startSessionBootRoster({')
  const end = source.indexOf('    // The boot OK line', start)
  if (start < 0 || end < 0) throw new Error('Missing session roster boot wiring')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/boot-roster.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const startSessionBootRoster = runInNewContext(`${helperJs}\nexports.startSessionBootRoster`, {
    ...globals, exports: {}, require: () => globals,
  })
  function run(emdashBoot: Promise<void>): Promise<void> {
    const { outputText } = ts.transpileModule(`const state = {};\n${source.slice(start, end)}\nstate.sessionpageAgentRehydration`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    return runInNewContext(outputText, { ...globals, emdashBoot, startSessionBootRoster })
  }
  return {
    run, registerExistingSessionpageAgents, unregisterForeignSessionpageAgents, settleSessionOwners, bootOwnerWithin,
    kickInboxForAgent, startSessionpageAgentRehydration, listAgents, logger, console, env, sessionBootTasks,
  }
}

describe('session roster boot', () => {
  it('publishes the wait before boot, then registers independently of the owner lookup', async () => {
    const f = setup()
    let finishBoot!: () => void
    const ready = f.run(new Promise<void>(resolve => { finishBoot = resolve }))
    expect(f.startSessionpageAgentRehydration).toHaveBeenCalledExactlyOnceWith(ready)
    expect(f.registerExistingSessionpageAgents).not.toHaveBeenCalled()
    expect(f.bootOwnerWithin).not.toHaveBeenCalled()
    finishBoot()
    await ready
    expect(f.registerExistingSessionpageAgents).toHaveBeenCalledExactlyOnceWith(f.env, {
      ownerUserId: null, bootTasks: f.sessionBootTasks,
    })
    // Sessions are settled to their own accounts before any binding is registered.
    expect(f.settleSessionOwners).toHaveBeenCalledBefore(f.registerExistingSessionpageAgents)
    await vi.waitFor(() => expect(f.kickInboxForAgent.mock.calls).toEqual([
      ['agent', 'boot-scan', 'task'],
      ['legacy', 'boot-scan', ''],
    ]))
    expect(f.sessionBootTasks.runSync.mock.calls.map(([name, id]) => [name, id])).toEqual([
      ['inbox-wake', 'task'],
      ['inbox-wake', ''],
    ])
    expect(f.bootOwnerWithin.mock.calls).toEqual([[60_000], [60_000]])
    expect(f.unregisterForeignSessionpageAgents).toHaveBeenCalledExactlyOnceWith(f.env, 'owner', f.sessionBootTasks)
  })

  it('skips foreign-row cleanup when the owner is unknown', async () => {
    const f = setup()
    f.bootOwnerWithin.mockResolvedValue(null)
    await f.run(Promise.resolve())
    await vi.waitFor(() => expect(f.kickInboxForAgent).toHaveBeenCalledExactlyOnceWith('legacy', 'boot-scan', ''))
    expect(f.unregisterForeignSessionpageAgents).not.toHaveBeenCalled()
  })

  it('propagates registration failure to the waiter and leaves the roster untouched', async () => {
    const f = setup()
    const error = new Error('roster unavailable')
    f.registerExistingSessionpageAgents.mockRejectedValue(error)
    await expect(f.run(Promise.resolve())).rejects.toBe(error)
    await vi.waitFor(() => expect(f.logger.warn).toHaveBeenCalledTimes(2))
    expect(f.console.warn).toHaveBeenCalledExactlyOnceWith('[sessionpage] session-page agent re-registration failed: roster unavailable')
    expect(f.listAgents).not.toHaveBeenCalled()
    expect(f.bootOwnerWithin).not.toHaveBeenCalled()
    expect(f.kickInboxForAgent).not.toHaveBeenCalled()
  })
})
