import { describe, expect, it } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { agentCardOf, type AgentCardIdentity } from '../../../../apps/desktop/src/session/shared/extensions/agent-card'

const device = (device_id: string, over: Partial<Device> = {}) => ({ device_id, label: device_id, is_online: true, capabilities: { terminals: [], runtimes: [] }, ...over }) as Device
const identity = (over: Partial<AgentCardIdentity> = {}): AgentCardIdentity => ({ id: 'a', display_name: 'Kip', type: 'agent', owner_user_id: 'me', device_id: 'studio', removed_at: null, ...over })

/** `<gugu-agent-picker>`'s button: the person's own agents only, and where each is. */
describe('agentCardOf', () => {
  it('names the computer, and whether it takes work now', () => {
    expect(agentCardOf(identity(), 'me', [device('studio', { is_online: false })], null))
      .toEqual({ agentId: 'user:a', name: 'Kip', face: null, computer: 'studio', thisComputer: false, online: false })
  })
  it('counts every build of one computer: this one, and online, if any is', () => {
    const rows = [device('studio', { machine_id: 'm', is_online: false }), device('studio-beta', { machine_id: 'm', is_current_device: true })]
    expect(agentCardOf(identity(), 'me', rows, 'data:x')).toMatchObject({ thisComputer: true, online: true, face: 'data:x' })
  })
  it('never names the assistant\'s cloud computer, which wakes on use', () => {
    expect(agentCardOf(identity(), 'me', [device('studio', { is_online: false, cloud_computer: 'asleep' })], null)).toMatchObject({ computer: null, online: true })
  })
  it('does not call a computer it does not know off', () => {
    for (const [one, devices] of [[identity({ device_id: null }), [device('studio')]], [identity(), []]] as const) {
      expect(agentCardOf(one, 'me', devices, null)).toMatchObject({ computer: null, thisComputer: false, online: true })
    }
  })
  it('answers nothing for what is not the person\'s agent', () => {
    for (const one of [null, identity({ owner_user_id: 'other' }), identity({ type: 'human' }), identity({ removed_at: '2026-01-01' })]) {
      expect(agentCardOf(one, 'me', [device('studio')], null)).toBeNull()
    }
  })
})
