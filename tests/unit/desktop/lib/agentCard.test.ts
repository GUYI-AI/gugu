import { describe, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { pickOne, type PickHost } from '../../../../apps/desktop/src/session/shared/extensions/app-pick-core'
import { agentCardOf, deviceCardOf, type AgentCardIdentity } from '../../../../apps/desktop/src/session/shared/extensions/agent-card'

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

/** `<gugu-device-picker own>`'s button: one of the account's computers by id, or this one. */
describe('deviceCardOf', () => {
  const rows = [device('11111111-1111-4111-8111-111111111111', { label: 'Studio', is_online: false }), device('22222222-2222-4222-8222-222222222222', { label: 'Air', is_current_device: true })]
  it('names the computer asked for, or this one without an id', () => {
    expect(deviceCardOf(rows, '11111111-1111-4111-8111-111111111111')).toEqual({ id: 'device:11111111-1111-4111-8111-111111111111', name: 'Studio', online: false, thisComputer: false })
    expect(deviceCardOf(rows, undefined)).toEqual({ id: 'device:22222222-2222-4222-8222-222222222222', name: 'Air', online: true, thisComputer: true })
  })
  it('answers nothing for a computer that is not the account\'s', () => {
    expect(deviceCardOf(rows, '33333333-3333-4333-8333-333333333333')).toBeNull()
  })
})

/** `<gugu-member-picker>`'s sheet: that chat's people and agents, and the one member picked. */
describe('picking a member of a chat', () => {
  const chat = '33333333-3333-4333-8333-333333333333'
  const members = [{ id: 'user:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Lin', kind: 'human' as const }, { id: 'user:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Kip', kind: 'agent' as const }]
  const host = (open: PickHost<(typeof members)[number]>['open']) => ({ open: vi.fn(open), members: async () => members, chat: async () => ({ name: 'Duty' }), agentCard: async () => null, write: async () => null })
  it('offers its people and agents together, the one held ticked, and answers the member picked', async () => {
    const picks = host(async () => ({ to: { chat, member: members[0]!.id }, visible: false, text: '' }))
    expect(await pickOne('chooseMember', { chat, preselect: members[1]!.id }, picks)).toBe(members[0])
    expect(picks.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pick: 'member', offers: ['agent-in-chat', 'person-in-chat'], chat: { id: chat, name: 'Duty', members }, preselect: members[1]!.id }))
  })
  it('answers null when the sheet is closed', async () => {
    expect(await pickOne('chooseMember', { chat }, host(async () => null))).toBeNull()
  })
})
