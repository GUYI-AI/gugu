// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { applyLocalePreference, getLocaleSnapshot } from '@/i18n/runtime'
import { remoteLinkFacts } from '@/lib/sshLinkOnline'
import { openRemoteSessionHostPipe } from '@/lib/remoteSessionHost'
import { link } from '@/lib/connection/link'
import { installRemoteHostsBridge } from '@shared/remote-hosts'
import { rpcOn } from '@renderer/lib/ipc'
import { closeMachineClient } from '@renderer/lib/machine-clients'

// Only the far end is silent. The RPC, route selection, client and its error text are real. Whether this device's own
// link is down does not decide it (as on dev): a machine the device list shows online, or reachable directly, is tried;
// one shown offline and reachable only through the cloud is refused at once with its name (Q1035 B2).
it.each([
  { online: false, heartbeat: false, directTerminal: false },
  { online: false, heartbeat: true, directTerminal: false },
  { online: false, heartbeat: false, directTerminal: true },
  { online: true, heartbeat: true, directTerminal: false },
])('machine read: local online=$online, cloud heartbeat=$heartbeat, direct=$directTerminal', async ({ online, heartbeat, directTerminal }) => {
  const id = 'machine-1'
  const facts = remoteLinkFacts(id, new Set(), null, heartbeat)
  const call = vi.fn(() => new Promise<never>(() => {}))
  const remove = installRemoteHostsBridge({
    listDevices: () => [{ id, label: 'Studio', ...facts, directTerminal, platform: 'linux', lastSeenAt: null, sessionDigest: null }],
    openSessionHost: device => openRemoteSessionHostPipe(device, {
      call, subscribe: () => () => {}, newClientId: () => 'client', isSshMachine: () => false, requestUpgrade: async () => false,
      usesDeviceLink: () => directTerminal,
    }),
    subscribeDevices: () => () => {}, pickFolder: async () => null,
  })
  const previous = getLocaleSnapshot().preference
  vi.useFakeTimers()
  try {
    applyLocalePreference('en-US', false)
    link.os(online)
    expect(link.state()).toBe(online ? 'up' : 'down')
    const refused = vi.fn()
    void rpcOn(id).sessionTimeline.sessionCreateOptions().catch(refused)
    await vi.advanceTimersByTimeAsync(0)
    if (directTerminal || heartbeat) {
      expect(call).toHaveBeenCalledExactlyOnceWith(id, 'taskhost.open', expect.anything(), expect.anything())
      expect(refused).not.toHaveBeenCalled()
    } else {
      expect(refused).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Could not reach Studio.' }))
      expect(call).not.toHaveBeenCalled()
    }
  } finally { closeMachineClient(id); remove(); link.os(true); applyLocalePreference(previous, false); vi.useRealTimers() }
})
