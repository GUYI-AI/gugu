import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { emdashSessionpageInventory, onEmdashSessionpageReapTrigger } from '../../../../apps/desktop/electron/session/main/embedded-boot'

function loadForTest() {
  const archival = [{ sessionId: 'active' }, { sessionId: 'archived', archived: true }]
  const getProjects = vi.fn(async (_options: { includeHidden: boolean }) => [{ id: 'visible' }, { id: 'hidden' }])
  const onSession = vi.fn<(channel: string, listener: (...args: unknown[]) => void) => () => void>()
    .mockImplementation(() => vi.fn())
  const onProject = vi.fn((_channel: string, _listener: () => void) => vi.fn())
  const onMount = vi.fn((_channel: string, _listener: () => void) => vi.fn())
  const error = vi.fn()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/core/sessions/host-inventory.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const imports: Record<string, unknown> = {
    '@main/core/projects/operations/getProjects': { getProjects },
    '@main/core/projects/project-events': { projectEvents: { on: onProject } },
    '@main/lib/logger': { log: { error } },
    './session-archival': { sessionArchivalInventory: () => archival },
    './session-events': { sessionEvents: { on: onSession } },
    './session-workspace-manager': { sessionWorkspaceManager: { hooks: { on: onMount } } },
  }
  const exports = {} as { emdashSessionpageInventory: typeof emdashSessionpageInventory; onEmdashSessionpageReapTrigger: typeof onEmdashSessionpageReapTrigger }
  runInNewContext(outputText, { exports, require: (id: string) => imports[id] })
  return { ...exports, archival, getProjects, onSession, onProject, onMount, error }
}

describe('session host inventory and reap triggers', () => {
  it('retains archived sessions and hidden projects in the inventory', async () => {
    const f = loadForTest()
    await expect(f.emdashSessionpageInventory()).resolves.toEqual({
      sessionIds: ['active', 'archived'], projectIds: ['visible', 'hidden'], archival: f.archival,
    })
    expect(f.getProjects).toHaveBeenCalledWith({ includeHidden: true })
  })

  it('passes the changed id on archive and restore, and unsubscribes every successful feed', () => {
    const f = loadForTest()
    const receive = vi.fn()
    const stop = f.onEmdashSessionpageReapTrigger(receive)
    const [[archivedName, archived], [createdName, created]] = f.onSession.mock.calls
    expect([archivedName, createdName, f.onProject.mock.calls[0][0], f.onMount.mock.calls[0][0]])
      .toEqual(['session:archived', 'session:created', 'project:deleted', 'session:torn-down'])
    archived('old')
    created({ id: 'new' }, false)
    created({ id: 'old' }, true)
    f.onProject.mock.calls[0][1]()
    f.onMount.mock.calls[0][1]()
    expect(receive.mock.calls).toEqual([
      ['session:archived', 'old'], ['session:created', undefined], ['session:created', 'old'],
      ['project:deleted'], ['session:torn-down'],
    ])
    stop()
    for (const subscription of [...f.onSession.mock.results, ...f.onProject.mock.results, ...f.onMount.mock.results]) {
      expect(subscription.value).toHaveBeenCalledOnce()
    }
  })

  it('logs an unavailable subscriber and still attaches the other feeds', () => {
    const f = loadForTest()
    const unavailable = new Error('fixture subscriber unavailable')
    f.onSession.mockImplementationOnce(() => { throw unavailable })
    const stop = f.onEmdashSessionpageReapTrigger(vi.fn())
    expect(f.error).toHaveBeenCalledWith(expect.stringContaining('session:archived'), unavailable)
    expect(f.onSession).toHaveBeenCalledTimes(2)
    expect(f.onProject).toHaveBeenCalledOnce()
    expect(f.onMount).toHaveBeenCalledOnce()
    stop()
    expect(f.onSession.mock.results[1].value).toHaveBeenCalledOnce()
  })
})
