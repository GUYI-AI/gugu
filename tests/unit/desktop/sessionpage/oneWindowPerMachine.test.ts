// @vitest-environment jsdom
// On the desktop the timeline page (peek) and the session page reach a machine through one session-host window: the
// machine's client (machine-clients), ❌ a second window of the page's own. Its subscriptions belong to the machine
// (`machineEventOn`), so they follow the machine to its next client.
import { describe, expect, it, vi } from 'vitest'

const machine = vi.hoisted(() => ({ subscribed: [] as string[], eventOn: vi.fn(() => () => undefined) }))
vi.mock('@renderer/lib/machine-clients', async (original) => ({
  ...await original<object>(),
  machineClient: () => ({ api: { eventOn: machine.eventOn, invoke: vi.fn() }, state: () => 'open' }),
  machineEventOn: (deviceId: string) => { machine.subscribed.push(deviceId); return () => undefined },
}))
const pipes = vi.hoisted(() => ({ opened: vi.fn() }))
vi.mock('@/lib/remoteSessionHost', async (original) => ({ ...await original<object>(), openPhoneSessionHostPipe: pipes.opened }))
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => ({ invoke: vi.fn(), eventOn: vi.fn() }) }))

const rpc = await import('@/components/session-watch/sessionpage-rpc')

describe('one session-host window per machine on the desktop', () => {
  it('the timeline page subscribes on the machine\'s own client and opens no window of its own', () => {
    rpc.subscribeSessionEvents('dev-1', 'sub-1', () => undefined)
    expect(machine.subscribed).toEqual(['dev-1'])
    expect(machine.eventOn).not.toHaveBeenCalled()
    expect(pipes.opened).not.toHaveBeenCalled()
  })
})
