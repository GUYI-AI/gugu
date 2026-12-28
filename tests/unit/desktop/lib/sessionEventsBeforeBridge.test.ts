/**
 * Stores subscribe to the session host while their modules are evaluated, before the entry installs the account's bridge.
 * Those subscriptions must end up on the bridge: a session the account's process opens by itself (a schedule, a spawn) is
 * announced only there.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

function recorder() {
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  return {
    invoke: vi.fn(),
    eventSend: vi.fn(),
    eventOn: (channel: string, cb: (data: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set()
      listeners.set(channel, set.add(cb))
      return () => { set.delete(cb) }
    },
    getPathForFile: () => '',
    send: (channel: string, data: unknown) => { for (const cb of listeners.get(channel) ?? []) cb(data) },
    count: (channel: string) => listeners.get(channel)?.size ?? 0,
  }
}

describe('a subscription made before the session host bridge', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  it('moves from the preload to the bridge once it is published, and unsubscribes from there', async () => {
    const preload = recorder()
    const bridge = recorder()
    vi.stubGlobal('window', { electronAPI: preload })
    const { events } = await import('../../../../apps/desktop/src/session/renderer/lib/ipc')
    const { publishSessionHostBridge } = await import('../../../../apps/desktop/src/session/renderer/lib/electron-api')
    const got = vi.fn()
    const off = events.on({ name: 'session:created' }, got)
    expect(preload.count('session:created')).toBe(1)

    publishSessionHostBridge(bridge)
    expect(preload.count('session:created')).toBe(0)
    bridge.send('session:created', { session: 'by-schedule' })
    expect(got).toHaveBeenCalledWith({ session: 'by-schedule' })

    off()
    expect(bridge.count('session:created')).toBe(0)
  })
})
