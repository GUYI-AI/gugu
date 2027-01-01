import { describe, expect, it, vi } from 'vitest'
import { botApiRoot, createGroupBots, groupBotFromRow } from '../../../../packages/core/src/cloud/groupBots'

const ROW = {
  agent_user_id: 'bot-1', display_name: '小M', avatar: null, bio: null, gugu_number: 1234, owner_user_id: 'creator',
  seated: true, listen_mode: 'passive', last_polled_at: '2026-12-19T10:00:00Z', origin: 'Muse', disabled: false, pending: false,
}
const client = (data: unknown, error: { code?: string; message: string } | null = null) => ({ rpc: vi.fn(async () => ({ data, error })) })

describe('group bots (gugu-dev#2745), as gugu-supabase #739 returns them', () => {
  it('reads every column of chat.group_bots and refuses a row without its id, name or the three flags', () => {
    expect(groupBotFromRow(ROW)).toEqual({
      id: 'bot-1', name: '小M', avatar: null, bio: null, guguNumber: 1234, ownerUserId: 'creator', seated: true,
      listenMode: 'passive', lastPolledAt: ROW.last_polled_at, origin: 'Muse', disabled: false, pending: false,
    })
    for (const broken of [{ agent_user_id: null }, { display_name: '' }, { seated: null }, { disabled: undefined }, { pending: 'false' }]) {
      expect(() => groupBotFromRow({ ...ROW, ...broken }), JSON.stringify(broken)).toThrow('incomplete row')
    }
  })

  it('addresses the bot-api function of the given backend', () => {
    expect(botApiRoot('https://db.example.test/')).toBe('https://db.example.test/functions/v1/bot-api')
  })

  it('calls each function on its schema with its own arguments; the key comes back once from create', async () => {
    const chat = client([ROW]), identity = client([{ agent_user_id: 'bot-1', token: 'secret' }])
    const bots = createGroupBots(chat, identity)
    await expect(bots.list('group-1')).resolves.toHaveLength(1)
    await expect(bots.create('group-1', '小M', 'Muse')).resolves.toEqual({ id: 'bot-1', token: 'secret' })
    await bots.setOrigin('bot-1', null)
    await bots.setDisabled('bot-1', true)
    expect(chat.rpc.mock.calls).toEqual([['group_bots', { p_chat_id: 'group-1' }]])
    expect(identity.rpc.mock.calls).toEqual([
      ['create_group_bot_v2', { p_chat_id: 'group-1', p_display_name: '小M', p_origin: 'Muse', p_confirmed: false }],
      ['set_bot_origin', { p_agent_user_id: 'bot-1', p_origin: null }],
      ['set_bot_disabled', { p_agent_user_id: 'bot-1', p_disabled: true }],
    ])
  })

  it('reads the creator’s bots with their groups, and makes one in no group', async () => {
    const identity = client([{ agent_user_id: 'bot-1', display_name: 'dot', avatar: null, bio: null, gugu_number: 7, last_polled_at: null,
      origin: null, disabled: false, groups: [{ chat_id: 'group-1', listen_mode: 'passive', pending: false }, { chat_id: 'group-2', listen_mode: null, pending: true }] }])
    await expect(createGroupBots(client([]), identity).mine()).resolves.toMatchObject([{ id: 'bot-1', name: 'dot',
      groups: [{ chatId: 'group-1', listenMode: 'passive', pending: false }, { chatId: 'group-2', listenMode: null, pending: true }] }])
    const made = client([{ agent_user_id: 'bot-2', token: 'secret' }])
    await expect(createGroupBots(client([]), made).createOwn('Muse', 'Muse')).resolves.toEqual({ id: 'bot-2', token: 'secret' })
    expect(made.rpc.mock.calls).toEqual([['create_bot', { p_display_name: 'Muse', p_origin: 'Muse' }]])
  })

  it('passes a refusal through with its SQLSTATE and refuses an answer without a list or a key', async () => {
    await expect(createGroupBots(client(null, { code: '42501', message: 'not a member' }), client([])).list('group-1'))
      .rejects.toMatchObject({ message: 'not a member', code: '42501' })
    await expect(createGroupBots(client(null), client([])).list('group-1')).rejects.toThrow('returned no list')
    await expect(createGroupBots(client([]), client([{ agent_user_id: 'bot-1' }])).create('group-1', 'x', null)).rejects.toThrow('returned no bot')
    await expect(createGroupBots(client([]), client(null)).rotate('bot-1')).rejects.toThrow('returned no token')
  })
})
