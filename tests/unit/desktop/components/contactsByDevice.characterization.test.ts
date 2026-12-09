import { expect, it } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { partitionContactsByDevice } from '@/components/contacts/contactsByDevice'

function device(deviceId: string, machineId: string, label: string, current = false): Device {
  return {
    device_id: deviceId, machine_id: machineId, label, hostname: label, platform: 'darwin',
    status: 'online', last_seen_at: '', is_online: true, is_current_device: current,
    capabilities: { terminals: [], runtimes: [] },
  }
}

function agent(id: string, deviceId: string, owner = 'owner'): ContactUser {
  return { id, display_name: id, avatar: null, bio: null, device_id: deviceId, owner_user_id: owner }
}

function group(id: string, members: string[]): ContactGroupChat {
  return { id, name: id, kind: 'group', avatar_url: null, member_count: members.length, is_muted: false }
}

it('groups installations by machine and adds an id only to duplicate remote labels', () => {
  const devices = [
    device('stable', 'machine-local', 'This Mac', true),
    device('beta', 'machine-local', 'Other build'),
    device('remote-a', '111111-full', 'Studio'),
    device('remote-b', '222222-full', 'Studio'),
    device('remote-c', '333333-full', 'Server'),
  ]
  const agents = [
    agent('beta-agent', 'beta'), agent('b', 'remote-b'), agent('a', 'remote-a'),
    agent('c', 'remote-c'), agent('cloud', 'cloud:project'), agent('unknown', 'removed-device'),
  ]
  const project = group('project', ['beta-agent'])
  const result = partitionContactsByDevice(agents, [project], { project: ['beta-agent'] }, devices, 'owner')
  expect(result.primaryKey).toBe('local')
  expect(result.sections.map(({ key, displayLabel, agents }) => [key, displayLabel, agents.map(agent => agent.id)])).toEqual([
    ['local', 'This Mac', ['beta-agent']],
    ['111111-full', 'Studio (111111)', ['a']],
    ['222222-full', 'Studio (222222)', ['b']],
    ['333333-full', 'Server', ['c']],
    ['cloud', null, ['cloud']],
    ['unknown', null, ['unknown']],
  ])
  expect(result.sections[0]?.groups).toEqual([project])
})

it('keeps unknown as the empty primary section and leaves shared groups in the cloud list', () => {
  const shared = agent('shared', 'remote', 'another-user')
  const chat = group('shared-chat', ['shared'])
  const result = partitionContactsByDevice([shared], [chat], { 'shared-chat': ['shared'] }, [device('remote', 'machine-remote', 'Studio')], 'owner')
  expect(result.primaryKey).toBe('unknown')
  expect(result.cloudGroups).toEqual([chat])
  expect(result.sections.map(({ key, agents, groups }) => [key, agents, groups])).toEqual([
    ['cloud', [shared], []],
    ['unknown', [], []],
  ])
})
