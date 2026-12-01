import { describe, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { projectsByChat } from '../../apps/desktop/src/components/contacts/groupRowFacts'
vi.mock('@/store/chatContext', () => ({ useChatStore: vi.fn() }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: vi.fn() }))

describe('group project facts', () => {
  it('keeps all computers and projects of a group, without duplicating repeated device rows', () => {
    const project = (id: string, chatId: string | null) => ({ localProjectId: id, chatId })
    const devices = [
      { device_id: 'a', projects: [project('one', 'group'), project('two', 'group'), project('unbound', null)] },
      { device_id: 'b', projects: [project('three', 'group'), project('four', 'other')] },
      { device_id: 'a', projects: [project('one', 'group')] },
      { device_id: 'c' },
    ] as Device[]
    const result = projectsByChat(devices)
    expect(result.get('group')?.map(({ device, project }) => [device.device_id, project.localProjectId]))
      .toEqual([['a', 'one'], ['a', 'two'], ['b', 'three']])
    expect(result.get('other')).toHaveLength(1)
    expect(result.has('')).toBe(false)
    expect(projectsByChat([]).size).toBe(0)
  })
})
