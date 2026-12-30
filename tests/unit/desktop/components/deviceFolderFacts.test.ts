// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/platform', async original => ({ ...await original<object>(), platform: { capabilities: { agentRuntime: true } } }))
const { deviceFolderFacts, folderFactsMoved } = await import('@/components/appBundle/useAppWorkspaceRevisions')

const row = (id: string, status: string, capabilities: Record<string, unknown> = {}) => ({ device_id: id, status, capabilities }) as never

describe('what a group folder in a page\'s context says of its machine', () => {
  it('moves when that machine starts telling another one its folder changes (updated), not on a heartbeat that changes neither', () => {
    const before = deviceFolderFacts([row('b', 'online'), row('c', 'online', { folder_watch: 1 })])
    expect(folderFactsMoved(before, deviceFolderFacts([row('b', 'online'), row('c', 'online', { folder_watch: 1 })]))).toBe(false)
    expect(folderFactsMoved(before, deviceFolderFacts([row('b', 'online', { folder_watch: 1 }), row('c', 'online', { folder_watch: 1 })]))).toBe(true)
  })

  it('moves when that machine goes on or off; a machine new to the list is no move of one on screen', () => {
    const before = deviceFolderFacts([row('b', 'online')])
    expect(folderFactsMoved(before, deviceFolderFacts([row('b', 'offline')]))).toBe(true)
    expect(folderFactsMoved(before, deviceFolderFacts([row('b', 'online'), row('d', 'online')]))).toBe(false)
  })
})
