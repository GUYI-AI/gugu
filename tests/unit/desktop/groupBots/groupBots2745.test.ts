import { describe, expect, it } from 'vitest'
import { createThenDescribe, groupBotLink, groupBotMentionHint } from '../../../../apps/desktop/src/lib/groups/groupBots'
import { canEditAgentListenMode } from '../../../../apps/desktop/src/lib/groups/groupMemberPermissions'
import { pickerModel } from '../../../../apps/desktop/src/components/member-picker/memberPickerModel'
import { contactWithProfile } from '../../../support/testHarness'

// gugu-dev#2745 群机器人:别处运行的智能体拿密钥接进它的群。
const NOW = Date.parse('2026-12-19T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000, HOUR = 60 * MIN

describe('what the last poll says', () => {
  it('switched off beats everything; never polled waits; over an hour is idle', () => {
    expect(groupBotLink({ disabled: true, lastPolledAt: ago(MIN) }, NOW)).toBe('disabled')
    expect(groupBotLink({ disabled: false, lastPolledAt: null }, NOW)).toBe('waiting')
    expect(groupBotLink({ disabled: false, lastPolledAt: ago(3 * MIN) }, NOW)).toBe('linked')
    expect(groupBotLink({ disabled: false, lastPolledAt: ago(2 * HOUR) }, NOW)).toBe('idle')
  })

  it('the @ picker says nothing under a bot that came lately', () => {
    const t = (key: string) => key
    expect(groupBotMentionHint(t, { disabled: false, lastPolledAt: ago(3 * MIN) }, NOW)).toBeNull()
    expect(groupBotMentionHint(t, { disabled: false, lastPolledAt: null }, NOW)).toBe('group.bots.notLinked')
    expect(groupBotMentionHint(t, { disabled: true, lastPolledAt: null }, NOW)).toBe('group.bots.disabledLine')
  })
})

describe('what a bot receives is the group managers\' to change', () => {
  const bot = { type: 'agent' as const, ownerUserId: 'creator' }
  const member = { my_role: 'member', can_manage: false }, admin = { my_role: 'admin', can_manage: true }
  it('its creator may not, a manager may; an ordinary agent stays its owner\'s', () => {
    expect(canEditAgentListenMode(bot, 'creator', member, true)).toBe(false)
    expect(canEditAgentListenMode(bot, 'admin-1', admin, true)).toBe(true)
    expect(canEditAgentListenMode(bot, 'creator', member, false)).toBe(true)
  })
})

describe('the viewer’s bots go into any group, and are picked for no private chat', () => {
  const mine = (id: string) => contactWithProfile({ id, type: 'agent', display_name: id, owner_user_id: 'me' })
  const model = (offered: boolean) => pickerModel({
    contacts: [mine('agent-1'), mine('bot-1')], currentUserId: 'me', devices: [], live: {},
    recentChats: new Map(), now: NOW, bots: { ids: new Set(['bot-1']), offered },
  })
  it('filling a group: under 外部接入, not under a device', () => {
    const filling = model(true)
    expect(filling.agents.map((entry) => entry.contact.id)).toEqual(['agent-1', 'bot-1'])
    expect(filling.sources.find((source) => source.kind === 'external')?.entries.map((entry) => entry.contact.id)).toEqual(['bot-1'])
    expect(filling.sourcesOf('bot-1')).toEqual(['external'])
    expect(filling.sources.flatMap((source) => source.kind === 'device' ? source.entries : []).map((entry) => entry.contact.id)).toEqual(['agent-1'])
  })
  it('picking someone to chat with: not offered', () => {
    const picking = model(false)
    expect(picking.agents.map((entry) => entry.contact.id)).toEqual(['agent-1'])
    expect(picking.sources.some((source) => source.kind === 'external')).toBe(false)
  })
})

describe('creating a bot keeps it once it exists', () => {
  it('a failed picture comes back beside the bot and its key, so the connect page still gets the key', async () => {
    const pictureFailed = new Error('upload failed')
    const made = await createThenDescribe(async () => ({ id: 'bot-1', token: '1:key' }), [
      async () => undefined,
      async () => { throw pictureFailed },
    ])
    expect(made).toEqual({ bot: { id: 'bot-1', token: '1:key' }, describeError: pictureFailed })
  })

  it('a failed create makes nothing and says why', async () => {
    const steps: string[] = []
    await expect(createThenDescribe(async () => { throw new Error('limit') }, [async (id) => { steps.push(id) }])).rejects.toThrow('limit')
    expect(steps).toEqual([])
  })
})
