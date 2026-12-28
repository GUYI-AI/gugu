import { expect, it, vi } from 'vitest'
import { createGroupWithInvitations, groupInvitationNote } from '@gugu/core/cloud/groupChat'

const people = ['a', 'b', 'c', 'd', 'a', 'owner'].map(id => ({ id, type: 'human', owner_user_id: null }))
const identities = [...people, { id: 'agent', type: 'agent', owner_user_id: 'owner' }]

it.each(['owner', 'agent'])('settles invitations in input order after group creation by %s', async actor => {
  const created = Promise.withResolvers<void>()
  const waits = Array.from({ length: 4 }, () => Promise.withResolvers<void>())
  const invites: string[] = []
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'create_gugu_group') {
      await created.promise
      return { data: { id: 'chat' }, error: null }
    }
    const id = String(args.p_invitee_user_id)
    invites.push(id)
    await waits[invites.length - 1]!.promise
    if (id === 'b' || id === 'd') return { data: null, error: { message: 'failed ' + id } }
    return { data: { chat_id: 'chat', status: 'pending', invitee_user_id: id }, error: null }
  })
  const pending = createGroupWithInvitations({ rpc, schema: () => ({ rpc }) }, ' Trip ', 'owner', actor, identities, null, 'chat')
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc.mock.calls[0]![1].p_initial_members).toEqual([{ user_id: 'agent', role: actor === 'owner' ? 'member' : 'admin' }])
  created.resolve()
  await vi.waitFor(() => expect(invites.length).toBeGreaterThan(0))
  const started = [...invites]
  for (const gate of [...waits].reverse()) gate.resolve()
  const result = await pending
  expect(result.member_user_ids).toEqual(['owner', 'agent'])
  expect(result.invitations.map(row => row.invitee_user_id)).toEqual(['a', 'c'])
  expect(result.invitation_errors).toEqual([
    { invitee_user_id: 'b', error: 'failed b' }, { invitee_user_id: 'd', error: 'failed d' },
  ])
  expect(rpc).toHaveBeenCalledTimes(5)
  for (const id of ['a', 'b', 'c', 'd']) {
    expect(rpc).toHaveBeenCalledWith('request_group_invitation_as_v2', {
      p_chat_id: 'chat', p_invitee_user_id: id, p_message: groupInvitationNote('Trip'), p_as_user_id: actor, p_confirmed: false,
    })
  }
  expect(started).toEqual(actor === 'owner' ? ['a', 'b', 'c', 'd'] : ['a'])
})
