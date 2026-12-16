import { expect, it } from 'vitest'
import { partnerDeviceGroups } from '../../../apps/desktop/src/mobile/partners/partnersModel'
import type { ContactGroupChat, ContactWithProfile } from '@gugu/core/shared/types/contacts'

const agent = (id: string, device: string): ContactWithProfile => ({
  id, type: 'agent', display_name: id, avatar: null, owner_user_id: 'owner',
  device_id: device, desired_status: null, agent_public: false, bio: null,
})
const room = (id: string): ContactGroupChat => ({ id, name: id, kind: 'group', avatar_url: null, is_muted: false })
const devices = new Map([['one', 'Host'], ['two', 'Host']])

it('does not merge identical device names and lists a room with two owned agents just once', () => {
  const a = agent('a', 'one'), b = agent('b', 'two'), g = room('g'), other = room('other')
  const groups = partnerDeviceGroups([b, a], [g, other], { g: ['outside', 'a', 'b'] }, devices, 'Agents')
  expect(groups.grouped).toEqual([
    { key: 'one', label: 'Host', agents: [a], rooms: [g] },
    { key: 'two', label: 'Host', agents: [b], rooms: [] },
  ])
  expect(groups.rest).toEqual([other])
})

it('keeps unassigned agents and groups with unknown rosters accessible', () => {
  const a = agent('a', 'missing'), g = room('g')
  expect(partnerDeviceGroups([a], [g], {}, devices, 'Agents')).toEqual({
    grouped: [{ key: '', label: 'Agents', agents: [a], rooms: [] }], rest: [g],
  })
  expect(partnerDeviceGroups([], [], {}, devices, 'Agents')).toEqual({ grouped: [], rest: [] })
})
