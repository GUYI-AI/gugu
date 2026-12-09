// @vitest-environment jsdom
// @@@roster-cell — who sits in a group is its roster cell (the chat store's rosterIds), not a copy on the contacts' group
// row. The contacts surfaces that ask "which of my groups seat this person" read the cell: common groups, an agent's
// group, the device a group sits under. The first frame after a restart has the stored cells already: the stored rosters
// are said before the stored list is painted, so no frame places a group under the wrong device.
import { describe, expect, it } from 'vitest'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import type { Device } from '@gugu/core/shared/types/chat'
import { commonGroupForAgent } from '../../../../apps/desktop/src/components/contacts/agentContactRequest'
import { partitionContactsByDevice } from '../../../../apps/desktop/src/components/contacts/contactsByDevice'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { openImRepository, replaceChatRowsAndIdentities } from '../../../../apps/desktop/src/lib/imRepository'
import { publishLocalFirstFrame } from '../../../../apps/desktop/src/lib/messages/chatSnapshotPublication'
import { contactGroupChatsOf, sharedGroupAgentsOf } from '../../../../apps/desktop/src/lib/groups/contactGroupChats'
import { chat } from '../../../support/testHarness'

const ME = 'me'
const studio: Device = { device_id: 'studio', machine_id: 'machine-studio', label: 'Studio', hostname: 'Studio', platform: 'darwin',
  status: 'online', last_seen_at: '', is_online: true, is_current_device: false, capabilities: { terminals: [], runtimes: [] } }
const myAgent: ContactUser = { id: 'agent-mine', display_name: 'Mine', avatar: null, bio: null, device_id: 'studio', owner_user_id: ME } as ContactUser
const groupRow = (id: string) => chat({ id, kind: 'group', name: id, peer_user_id: null, status: 'active' })
const seat = (user_id: string) => ({ user_id, role: 'member', type: user_id.startsWith('agent') ? 'agent' : 'human', listen_mode: null })

describe('a group\'s seats are its roster cell', () => {
  it('common groups, an agent\'s group and the device a group sits under follow the cell, with no copy on the row', () => {
    const groups: ContactGroupChat[] = contactGroupChatsOf([groupRow('g-1'), groupRow('g-2')])
    expect(groups.every(group => !('member_user_ids' in group) && !('member_count' in group))).toBe(true)
    let rosterIds: Record<string, readonly string[]> = { 'g-1': [ME, 'friend'], 'g-2': [ME] }
    const common = () => groups.filter(group => rosterIds[group.id]?.includes('friend')).map(group => group.id)
    expect(common()).toEqual(['g-1'])
    expect(commonGroupForAgent('agent-mine', groups, rosterIds)).toBeNull()
    expect(partitionContactsByDevice([myAgent], groups, rosterIds, [studio], ME).cloudGroups.map(group => group.id)).toEqual(['g-1', 'g-2'])

    // The roster of g-2 moves (my agent and the friend join): every answer moves with it.
    rosterIds = { ...rosterIds, 'g-2': [ME, 'friend', 'agent-mine'] }
    expect(common()).toEqual(['g-1', 'g-2'])
    expect(commonGroupForAgent('agent-mine', groups, rosterIds)?.id).toBe('g-2')
    const partition = partitionContactsByDevice([myAgent], groups, rosterIds, [studio], ME)
    expect(partition.sections.find(section => section.key === 'machine-studio')?.groups.map(group => group.id)).toEqual(['g-2'])
    expect(partition.cloudGroups.map(group => group.id)).toEqual(['g-1'])
  })

  it('somebody else\'s agent in a group is a shared agent by the cell', () => {
    const groups = contactGroupChatsOf([groupRow('g-1')])
    const theirs = { id: 'agent-theirs', display_name: 'Theirs', avatar: null, type: 'agent', owner_user_id: 'other' }
    expect(sharedGroupAgentsOf(groups, { 'g-1': [ME, 'agent-theirs'] }, { 'agent-theirs': theirs } as never, ME).map(agent => agent.id)).toEqual(['agent-theirs'])
    expect(sharedGroupAgentsOf(groups, { 'g-1': [ME] }, { 'agent-theirs': theirs } as never, ME)).toEqual([])
  })

  it('the first frame after a restart: the stored rosters are said before the stored list is painted', async () => {
    const adapter = createMemoryLocalSyncDb()
    const before = await openImRepository(ME, { adapter, storage: window.localStorage })
    const rosters = new Map([['g-2', { seats: [seat(ME), seat('agent-mine')] }]])
    await replaceChatRowsAndIdentities(before, [groupRow('g-1'), groupRow('g-2')], [], undefined, () => rosters)
    before.close()

    const after = await openImRepository(ME, { adapter, storage: window.localStorage })
    const said: string[] = []
    let rosterIds: Readonly<Record<string, readonly string[]>> = {}
    publishLocalFirstFrame(after, () => true, () => {}, () => {}, (ids) => { said.push('rosters'); rosterIds = ids }, () => {
      said.push('paint')
      // What the contacts page draws in that frame: g-2 under my agent's device, g-1 among the cloud groups.
      const groups = contactGroupChatsOf([groupRow('g-1'), groupRow('g-2')])
      const partition = partitionContactsByDevice([myAgent], groups, rosterIds, [studio], ME)
      expect(partition.sections.find(section => section.key === 'machine-studio')?.groups.map(group => group.id)).toEqual(['g-2'])
      expect(partition.cloudGroups.map(group => group.id)).toEqual(['g-1'])
    })
    expect(said).toEqual(['rosters', 'paint'])
    after.close()
  })
})
