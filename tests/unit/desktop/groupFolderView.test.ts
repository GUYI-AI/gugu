import { expect, it } from 'vitest'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { countGroupFolderAgents, folderPath, groupFolderMachines, groupFolders } from '@/lib/groups/groupFolderView'
import { device } from '../../support/testHarness'

const devices = [
  device('old-local', [], { machine_id: 'mac', is_online: false }),
  device('local', [], { machine_id: 'mac', is_current_device: true }),
  device('office', [], { label: 'Office' }),
  device('offline', [], { label: 'Laptop', is_online: false }),
]
const machines = groupFolderMachines(devices, 'local')

it('groups endpoints by physical machine, sorts local then by name (state never moves a group), and keeps original mount addresses', () => {
  const mounts = [
    { deviceId: 'offline', path: 'D:\\work\\Beta' },
    { deviceId: 'old-local', path: '/Users/owner/Zulu' },
    { deviceId: 'office', path: '/work/Studio' },
    { deviceId: 'local', path: '/Users/owner/Alpha' },
  ].map(place => ({ ...place, chatId: 'group', createdAt: '2026-12-04T00:00:00.000Z' }))
  const groups = groupFolders(mounts, machines, 'en', 'Local')
  expect(groups.map(({ label, online }) => [label, online])).toEqual([['Local', true], ['Laptop', false], ['Office', true]])
  expect(groups[0].folders.map(({ deviceId, path }) => [deviceId, path])).toEqual([
    ['local', '/Users/owner/Alpha'], ['old-local', '/Users/owner/Zulu'],
  ])
})

it('shortens only the actual home directory and preserves Windows path spelling', () => {
  expect(folderPath('/Users/owner/Alpha', '/Users/owner')).toBe('~/Alpha')
  expect(folderPath('/Users/owner2/Alpha', '/Users/owner')).toBe('/Users/owner2/Alpha')
  expect(folderPath('/Users/owner', undefined)).toBe('/Users/owner')
  expect(folderPath('c:\\USERS\\Owner\\Alpha', 'C:/Users/owner')).toBe('~\\Alpha')
})

it('counts only my group agents at the exact path on the same device', () => {
  const agent = (id: string, deviceId: string, path: string, ownerId = 'owner'): ContactWithProfile => ({
    id, type: 'agent', display_name: id, avatar: null, bio: null, agent_public: null, desired_status: null,
    owner_user_id: ownerId, device_id: deviceId, project_path: path,
  })
  const contacts = [
    agent('mine', 'old-local', '/repo'), agent('foreign', 'local', '/repo', 'another-owner'),
    agent('elsewhere', 'office', '/repo'), agent('child', 'local', '/repo/sub'), agent('outside', 'local', '/repo'),
  ]
  const members = ['mine', 'foreign', 'elsewhere', 'child'].map(id => ({ id }) as GroupAgentItem)
  const count = countGroupFolderAgents(contacts, members, 'owner', machines)
  expect(count('mac', '/repo')).toBe(1)
  expect(count('office', '/repo')).toBe(1)
  expect(count('mac', '/repo/sub')).toBe(1)
  expect(count('mac', '/re')).toBe(0)
})
