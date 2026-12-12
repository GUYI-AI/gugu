import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { emdashSessionpageInventory, onEmdashSessionpageArchivalTrigger } from '../../../../apps/desktop/electron/session/main/embedded-boot'

function loadForTest() {
  const archival = [{ sessionId: 'active' }, { sessionId: 'archived', archived: true }]
  const onSession = vi.fn<(channel: string, listener: (...args: unknown[]) => void) => () => void>()
    .mockImplementation(() => vi.fn())
  const error = vi.fn()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/core/sessions/host-inventory.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const imports: Record<string, unknown> = {
    '@main/lib/logger': { log: { error } },
    './session-archival': { sessionArchivalInventory: () => archival },
    './session-events': { sessionEvents: { on: onSession } },
  }
  const exports = {} as { emdashSessionpageInventory: typeof emdashSessionpageInventory; onEmdashSessionpageArchivalTrigger: typeof onEmdashSessionpageArchivalTrigger }
  runInNewContext(outputText, { exports, require: (id: string) => imports[id] })
  return { ...exports, archival, onSession, error }
}

describe('session host inventory and archival triggers', () => {
  it('reports every task\'s archival state, archived ones included', async () => {
    const f = loadForTest()
    await expect(f.emdashSessionpageInventory()).resolves.toEqual({ archival: f.archival })
  })

  it('passes the changed id on archive and restore, and unsubscribes every successful feed', () => {
    const f = loadForTest()
    const receive = vi.fn()
    const stop = f.onEmdashSessionpageArchivalTrigger(receive)
    const [[archivedName, archived], [createdName, created]] = f.onSession.mock.calls
    expect([archivedName, createdName]).toEqual(['session:archived', 'session:created'])
    archived('old')
    created({ id: 'new' }, false)
    created({ id: 'old' }, true)
    expect(receive.mock.calls).toEqual([
      ['session:archived', 'old'], ['session:created', undefined], ['session:created', 'old'],
    ])
    stop()
    for (const subscription of f.onSession.mock.results) expect(subscription.value).toHaveBeenCalledOnce()
  })

  it('logs an unavailable subscriber and still attaches the other feed', () => {
    const f = loadForTest()
    const unavailable = new Error('fixture subscriber unavailable')
    f.onSession.mockImplementationOnce(() => { throw unavailable })
    const stop = f.onEmdashSessionpageArchivalTrigger(vi.fn())
    expect(f.error).toHaveBeenCalledWith(expect.stringContaining('session:archived'), unavailable)
    expect(f.onSession).toHaveBeenCalledTimes(2)
    stop()
    expect(f.onSession.mock.results[1].value).toHaveBeenCalledOnce()
  })
})
