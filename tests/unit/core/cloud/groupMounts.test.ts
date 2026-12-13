import { describe, expect, it, vi } from 'vitest'
import { listGroupMountCounts, listMyMounts, mountGroupFolder, unmountGroupFolder } from '../../../../packages/core/src/cloud/groupMounts'

const client = (data: unknown, error: { message: string } | null = null) => ({ rpc: vi.fn(async () => ({ data, error })) })

describe('group mounts: (device, path, group) on the account', () => {
  it('reads my mounts and refuses a row it cannot read', async () => {
    const rows = [{ chat_id: 'g1', device_id: 'd1', path: '/work/a', created_at: '2026-12-02T10:00:00Z' }]
    await expect(listMyMounts(client(rows))).resolves.toEqual([
      { chatId: 'g1', deviceId: 'd1', path: '/work/a', createdAt: '2026-12-02T10:00:00.000Z' },
    ])
    await expect(listMyMounts(client([{ chat_id: 'g1', device_id: 'd1', created_at: '2026-12-02T10:00:00Z' }]))).rejects.toThrow('list_my_mounts: row has no path')
    await expect(listMyMounts(client(null))).rejects.toThrow('list_my_mounts: response must be an array')
  })

  it('mounts and unmounts with one call naming the device, and says whether anything changed', async () => {
    const mounted = client(true)
    await expect(mountGroupFolder(mounted, { deviceId: 'd2', chatId: 'g1', path: '/srv/x' })).resolves.toBe(true)
    expect(mounted.rpc).toHaveBeenCalledWith('mount_group_folder', { p_device_id: 'd2', p_chat_id: 'g1', p_path: '/srv/x' })
    const unmounted = client(false)
    await expect(unmountGroupFolder(unmounted, { deviceId: 'd2', chatId: 'g1', path: '/srv/x' })).resolves.toBe(false)
    expect(unmounted.rpc).toHaveBeenCalledWith('unmount_group_folder', { p_device_id: 'd2', p_chat_id: 'g1', p_path: '/srv/x' })
    await expect(mountGroupFolder(client(null, { message: 'not a member' }), { deviceId: 'd2', chatId: 'g1', path: '/x' }))
      .rejects.toThrow('mount_group_folder: not a member')
    await expect(mountGroupFolder(client({}), { deviceId: 'd2', chatId: 'g1', path: '/x' })).rejects.toThrow('mount_group_folder: response must be a boolean')
  })

  it('reads how many folders each member mounted, never their paths', async () => {
    const counts = client([{ user_id: 'u1', folder_count: 2 }, { user_id: 'u2', folder_count: '1' }])
    await expect(listGroupMountCounts(counts, 'g1')).resolves.toEqual([{ userId: 'u1', folderCount: 2 }, { userId: 'u2', folderCount: 1 }])
    expect(counts.rpc).toHaveBeenCalledWith('list_group_mounts', { p_chat_id: 'g1' })
    await expect(listGroupMountCounts(client([{ user_id: 'u1' }]), 'g1')).rejects.toThrow('list_group_mounts: row has no folder_count')
  })
})
