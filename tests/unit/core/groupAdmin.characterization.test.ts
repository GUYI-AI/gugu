import { describe, expect, it, vi } from 'vitest'
import {
  createGroupAdmin,
  type GroupAdminRpcClient,
} from '../../../packages/core/src/cloud/groupAdmin'

function fixture() {
  const rpc = vi.fn<GroupAdminRpcClient['rpc']>()
  const admin = createGroupAdmin({ rpc }, 'actor')
  return {
    rpc,
    admin,
    reply(data: unknown) { rpc.mockResolvedValueOnce({ data, error: null }) },
  }
}

const capabilities = {
  id: 'chat', my_role: null, can_manage: false, can_dissolve: false, can_archive_topic: false,
}

describe('authenticated group admin transport', () => {
  it('rejects an empty actor before any RPC and preserves the trusted actor in reads', async () => {
    const f = fixture()
    expect(() => createGroupAdmin({ rpc: f.rpc }, '  ')).toThrow('requires an explicit actor')
    expect(f.rpc).not.toHaveBeenCalled()

    f.reply(capabilities)
    await expect(f.admin.info('chat')).resolves.toBe(capabilities)
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith('group_info_as', { p_chat_id: 'chat', p_as_user_id: 'actor' })
  })

  it('reports service errors and rejects missing capabilities, unknown roles and wrong receipts', async () => {
    const f = fixture()
    f.rpc.mockResolvedValueOnce({ data: null, error: { code: '40P01', message: 'rolled back' } })
    await expect(f.admin.archive('chat')).rejects.toMatchObject({ code: '40P01', message: 'rolled back' })
    f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'denied' } })
    await expect(f.admin.archive('chat')).rejects.toThrow('denied')

    f.reply({ ...capabilities, can_manage: undefined })
    await expect(f.admin.info('chat')).rejects.toThrow('database returned no capabilities')
    f.reply({ ...capabilities, my_role: 'visitor' })
    await expect(f.admin.info('chat')).rejects.toThrow('database returned no actor role')
    f.reply({ chat_id: 'chat', user_id: 'different', role: 'admin' })
    await expect(f.admin.setRole('chat', 'member', 'admin')).rejects.toThrow('database did not confirm user_id')
  })

  it('passes update changes intact and recognizes idempotent removal', async () => {
    const f = fixture()
    const changes = { name: 'Renamed' }
    const updated = { ...capabilities, my_role: 'admin', can_manage: true }
    f.reply(updated)
    await expect(f.admin.update('chat', changes)).resolves.toBe(updated)
    expect(f.rpc).toHaveBeenLastCalledWith('update_group_as', {
      p_chat_id: 'chat', p_changes: changes, p_as_user_id: 'actor',
    })

    const absent = { chat_id: 'chat', user_id: 'member', status: 'already_absent' }
    f.reply(absent)
    await expect(f.admin.remove('chat', 'member')).resolves.toBe(absent)
    expect(f.rpc).toHaveBeenLastCalledWith('remove_group_member_as', {
      p_chat_id: 'chat', p_member_user_id: 'member', p_as_user_id: 'actor',
    })
    f.reply({ ...absent, status: 'pending' })
    await expect(f.admin.remove('chat', 'member')).rejects.toThrow('removal was not confirmed')
  })

  it('requires authoritative object and list rows and passes list filters', async () => {
    const f = fixture()
    f.reply(null)
    await expect(f.admin.restore('chat')).rejects.toThrow('database returned no authoritative result')
    f.reply({})
    await expect(f.admin.joinRequests('chat')).rejects.toThrow('database returned no list')
    expect(f.rpc).toHaveBeenLastCalledWith('list_group_join_requests', {
      p_chat_id: 'chat', p_include_decided: true, p_as_user_id: 'actor',
    })

    const row = { request_id: 'request' }
    f.reply([row])
    await expect(f.admin.managedJoinRequests(false)).resolves.toEqual([row])
    expect(f.rpc).toHaveBeenLastCalledWith('list_managed_group_join_requests', {
      p_include_decided: false, p_as_user_id: 'actor',
    })
    f.reply([[]])
    await expect(f.admin.invitations(true, false)).rejects.toThrow('database returned no authoritative result')
    expect(f.rpc).toHaveBeenLastCalledWith('list_group_invitations_as', {
      p_sent: true, p_include_decided: false, p_as_user_id: 'actor',
    })
  })

  it('retains task seating and distinguishes invitation status receipts', async () => {
    const f = fixture()
    const joining = { chat_id: 'chat', status: 'pending_approval' }
    f.reply(joining)
    await expect(f.admin.addAgent('chat', 'agent', { asTask: true })).resolves.toBe(joining)
    expect(f.rpc).toHaveBeenLastCalledWith('add_group_agent', {
      p_chat_id: 'chat', p_agent_user_id: 'agent', p_message: null, p_as_user_id: 'actor', p_as_task: true,
    })
    f.reply({ chat_id: 'chat', status: 'unknown' })
    await expect(f.admin.addAgent('chat', 'agent')).rejects.toThrow('unexpected membership result')
    expect(f.rpc).toHaveBeenLastCalledWith('add_group_agent', expect.objectContaining({ p_as_task: false }))

    const pending = { chat_id: 'chat', status: 'pending' }
    f.reply(pending)
    await expect(f.admin.invite('chat', 'guest', 'hi')).resolves.toBe(pending)
    expect(f.rpc).toHaveBeenLastCalledWith('request_group_invitation_as', {
      p_chat_id: 'chat', p_invitee_user_id: 'guest', p_message: 'hi', p_as_user_id: 'actor',
    })
    f.reply({ invitation_id: 'invite', status: 'pending_approval' })
    await expect(f.admin.decideInvitation('invite', true)).resolves.toMatchObject({ status: 'pending_approval' })
    f.reply({ invitation_id: 'invite', status: 'accepted' })
    await expect(f.admin.decideInvitation('invite', false)).rejects.toThrow('invitation decision was not confirmed')
  })

  it('requires an announcement ID and exactly one numeric restoration receipt', async () => {
    const f = fixture()
    f.reply({ chat_id: 'chat', id: '' })
    await expect(f.admin.postAnnouncement('chat', 'Notice')).rejects.toThrow('announcement was not confirmed')
    const receipt = { adjustment_id: 'adjustment', restored: 0 }
    f.reply([receipt])
    await expect(f.admin.undoFlood('adjustment')).resolves.toBe(receipt)
    f.reply([receipt, receipt])
    await expect(f.admin.undoFlood('adjustment')).rejects.toThrow('restoration was not confirmed')
    f.reply([{ ...receipt, restored: '0' }])
    await expect(f.admin.undoFlood('adjustment')).rejects.toThrow('restoration was not confirmed')
  })
})
