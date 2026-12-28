import { describe, expect, it, vi } from 'vitest'
import { createGroupAdmin, NEW_AGENT } from '../../../../packages/core/src/cloud/groupAdmin'
import { createGroupBots } from '../../../../packages/core/src/cloud/groupBots'

const missing = { code: 'PGRST202', message: 'Could not find the function' }

/** A client whose rule functions answer `errors[name]`; every other function succeeds with `data[name]`. */
function server(errors: Record<string, { code: string; message: string }>, data: Record<string, unknown> = {}) {
  const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) =>
    errors[name] ? { data: null, error: errors[name] } : { data: data[name] ?? null, error: null })
  return { rpc, client: { rpc, schema: () => ({ rpc }) }, called: () => rpc.mock.calls.map(([name]) => name) }
}

describe('a server without the sandbox rule', () => {
  const before = {
    check_invite_policy_as: missing, request_group_invitation_as_v2: missing, create_group_bot_v2: missing,
    sandbox_rule_required: missing,
  }

  it('asks nothing', async () => {
    const { client } = server(before)
    await expect(createGroupAdmin(client, 'owner').checkInvitePolicy('group', [NEW_AGENT])).resolves.toEqual({ answer: 'allow' })
  })

  it('invites by the call made before the rule, with its arguments', async () => {
    const { client, rpc } = server(before, { request_group_invitation_as: { chat_id: 'group', status: 'joined' } })
    await createGroupAdmin(client, 'owner').invite('group', 'guest', 'note', true)
    expect(rpc).toHaveBeenLastCalledWith('request_group_invitation_as', { p_chat_id: 'group', p_invitee_user_id: 'guest', p_message: 'note', p_as_user_id: 'owner' })
  })

  it('creates a bot by the call made before the rule, with its arguments', async () => {
    const { client, rpc } = server(before, { create_group_bot: [{ agent_user_id: 'bot', token: 'token' }] })
    await expect(createGroupBots(client, client).create('group', 'Bot', null, true)).resolves.toEqual({ id: 'bot', token: 'token' })
    expect(rpc).toHaveBeenLastCalledWith('create_group_bot', { p_chat_id: 'group', p_display_name: 'Bot', p_origin: null })
  })
})

describe('a server with the sandbox rule', () => {
  it('has a PGRST202 of its own thrown, and nothing is done the old way', async () => {
    const { client, called } = server({ check_invite_policy_as: missing, request_group_invitation_as_v2: missing, create_group_bot_v2: missing }, { sandbox_rule_required: false })
    const admin = createGroupAdmin(client, 'owner')
    await expect(admin.checkInvitePolicy('group', [NEW_AGENT])).rejects.toMatchObject({ code: 'PGRST202' })
    await expect(admin.invite('group', 'guest', 'note')).rejects.toMatchObject({ code: 'PGRST202' })
    await expect(createGroupBots(client, client).create('group', 'Bot', null)).rejects.toMatchObject({ code: 'PGRST202' })
    expect(called()).not.toContain('request_group_invitation_as')
    expect(called()).not.toContain('create_group_bot')
  })

  it('has any other error thrown without asking about the rule', async () => {
    const { client, called } = server({ request_group_invitation_as_v2: { code: '42501', message: 'invite_confirmation_required' } })
    await expect(createGroupAdmin(client, 'owner').invite('group', 'guest', 'note')).rejects.toThrow('invite_confirmation_required')
    expect(called()).toEqual(['request_group_invitation_as_v2'])
  })
})
