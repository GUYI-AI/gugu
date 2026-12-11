import { describe, expect, it, vi } from 'vitest'
import { createComputerTabDirectory, type ComputerTab } from '@main/core/browser/computer-tab-directory'
import { computerTabLink } from '@gugu/core/shared/ui/guguLink'

const rows: ComputerTab[] = [
  { address: { kind: 'session', id: 'sa', tabId: 'same' }, kind: 'browser', title: 'mine', pageKey: 'p1' },
  { address: { kind: 'session', id: 'sa', tabId: 'local-app' }, kind: 'app', title: 'mine app', pageKey: 'p2' },
  { address: { kind: 'chat', id: 'ga', tabId: 'same' }, kind: 'browser', title: 'group web', pageKey: 'p3' },
  { address: { kind: 'chat', id: 'ga', tabId: 'group-app' }, kind: 'app', title: 'group app', pageKey: 'p4' },
  { address: { kind: 'chat', id: 'owner-only', tabId: 'hidden' }, kind: 'app', title: 'do not disclose', pageKey: 'p5' },
  { address: { kind: 'session', id: 'sa', tabId: 'local-file' }, kind: 'file', title: 'mine file' },
]
function fixture(server = false) {
  const release = vi.fn()
  const listeners = new Set<() => void>()
  const action = vi.fn(async (_tab: ComputerTab, _action: 'observe') => _tab.title)
  const lend = vi.fn(async (tab: ComputerTab) => ({
    act: (verb: 'observe') => action(tab, verb),
    release,
    closeTab: async () => {},
    onClose: (close: () => void) => { listeners.add(close); return () => { listeners.delete(close) } },
  }))
  const ownGroups = vi.fn(async (_caller: { actorId: string | null }) => new Map([['ga', 'Group A']]))
  const readTabs = vi.fn(async () => rows)
  const wake = vi.fn(async (_tab: ComputerTab) => {})
  const host = createComputerTabDirectory({ server, wake, ownGroups, readTabs, open: lend })
  const run = new AbortController()
  const caller = { actorId: 'actual-agent', sessionId: 'sa', signal: run.signal }
  const req = () => new AbortController().signal
  const get = (i: number) => host.acquire(caller, computerTabLink(rows[i]!.address), req())
  return { host, wake, run, caller, req, get, ownGroups, readTabs, lend, release, action, listeners }
}

describe('host computer tabs', () => {
  it('lists then borrows the four permitted pages by scoped link, not a file or an owner-only group', async () => {
    const f = fixture()
    expect((await f.host.list(f.caller, f.req())).map(x => [x.title, x.canBorrow]))
      .toEqual([['mine', true], ['mine app', true], ['group web', true], ['group app', true], ['mine file', false]])
    for (const [i, title] of [[0, 'mine'], [1, 'mine app'], [2, 'group web'], [3, 'group app']] as const) {
      const lease = await f.get(i)
      expect(await lease.act('observe', new AbortController().signal)).toBe(title)
      await lease.release()
    }
    await expect(f.get(4)).rejects.toThrow('That tab is not available')
    await expect(f.get(5)).rejects.toThrow('That tab is not available')
    expect(f.lend).toHaveBeenCalledTimes(4)
    expect(f.release).toHaveBeenCalledTimes(4)
    expect(f.ownGroups.mock.calls.every(([caller]) => caller.actorId === 'actual-agent')).toBe(true)
  })
  it.each(['removed', 'unreadable'])('refuses and returns an old group lease at the next action if %s', async (mode) => {
    const f = fixture()
    const lease = await f.get(3)
    await expect(lease.act('observe', new AbortController().signal)).resolves.toBe('group app')
    if (mode === 'unreadable') f.ownGroups.mockRejectedValue(new Error('unreachable'))
    else f.ownGroups.mockResolvedValue(new Map())
    await expect(lease.act('observe', new AbortController().signal)).rejects.toThrow(mode === 'unreadable' ? /could not be checked.*unreachable/ : 'That tab is not available')
    expect(lease.signal.aborted).toBe(true)
    expect(f.release).toHaveBeenCalledTimes(1)
    expect(f.action).toHaveBeenCalledTimes(1)
    await expect(f.get(3)).rejects.toThrow()
    f.ownGroups.mockResolvedValue(new Map([['ga', 'Group A']]))
    const next = await f.get(3)
    await next.release()
    expect(f.release).toHaveBeenCalledTimes(2)
  })
  it('does not grant if membership changed while resolving the exact pane', async () => {
    const f = fixture()
    f.readTabs.mockImplementationOnce(async () => { f.ownGroups.mockResolvedValue(new Map()); return rows })
    await expect(f.get(3)).rejects.toThrow('That tab is not available')
    expect(f.lend).not.toHaveBeenCalled()
  })
  it('brings back the page of a group tab nobody has on screen, and lends it only to one still in the group', async () => {
    const f = fixture()
    const undrawn = rows.map(row => row.title === 'group web' ? { ...row, pageKey: undefined } : row)
    f.readTabs.mockResolvedValue(undrawn)
    expect((await f.host.list(f.caller, f.req())).find(x => x.title === 'group web')?.canBorrow).toBe(true)
    f.wake.mockImplementation(async () => { f.readTabs.mockResolvedValue(rows) })
    await (await f.get(2)).release()
    expect(f.wake.mock.calls.map(([tab]) => tab.address)).toEqual([rows[2]!.address])
    f.readTabs.mockResolvedValue(undrawn)
    f.wake.mockImplementation(async () => { f.readTabs.mockResolvedValue(rows); f.ownGroups.mockResolvedValue(new Map()) })
    await expect(f.get(2)).rejects.toThrow('That tab is not available')
    expect(f.lend).toHaveBeenCalledTimes(1)
  })
  it('rejects borrowers while held and goes away immediately on page close or session stop', async () => {
    const f = fixture()
    const held = await f.get(3)
    await expect(f.get(3)).rejects.toThrow('already in use')
    ;[...f.listeners].forEach(close => close())
    expect(held.signal.aborted).toBe(true)
    await held.release()
    const own = await f.get(0)
    f.run.abort()
    expect(own.signal.aborted).toBe(true)
    await own.release()
  })
  it('allows own tabs without reading group ACL, and never lends on the headless server', async () => {
    const f = fixture()
    f.ownGroups.mockRejectedValue(new Error('unreachable'))
    const own = await f.get(0)
    expect(await own.act('observe', new AbortController().signal)).toBe('mine')
    await own.release()
    expect(f.ownGroups).not.toHaveBeenCalled()
    await expect(f.get(3)).rejects.toThrow('could not be checked')
    const server = fixture(true)
    expect((await server.host.list(server.caller, server.req())).every(row => !row.canBorrow)).toBe(true)
    await expect(server.get(0)).rejects.toThrow('That tab is not available')
    expect(server.lend).not.toHaveBeenCalled()
  })
})
