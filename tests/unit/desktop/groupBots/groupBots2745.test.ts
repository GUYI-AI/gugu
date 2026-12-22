import { describe, expect, it } from 'vitest'
import '../../../../apps/desktop/src/i18n/registerMessagingCatalog'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { botStepsOf, createThenDescribe, groupBotInstructions, groupBotLink, groupBotMentionHint, wakesOnlyBots } from '../../../../apps/desktop/src/lib/groups/groupBots'
import { canEditAgentListenMode } from '../../../../apps/desktop/src/lib/groups/groupMemberPermissions'
import { pickerModel } from '../../../../apps/desktop/src/components/member-picker/memberPickerModel'
import { contactWithProfile, message } from '../../../support/testHarness'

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

describe('a message\'s steps for the bots it woke', () => {
  const sent = (overrides = {}) => message({ seq: 10, is_mine: true, wakes: ['bot-1', 'agent-1'], created_at: ago(MIN), ...overrides })
  it('waiting until the bot\'s read position passes the message, then taken; expired after the 24 hours it is kept', () => {
    const bots = new Set(['bot-1'])
    expect(botStepsOf(sent(), bots, { 'bot-1': 9 }, undefined, NOW)).toBe('bot-1:waiting')
    expect(botStepsOf(sent(), bots, { 'bot-1': 10 }, undefined, NOW)).toBe('bot-1:taken')
    expect(botStepsOf(sent({ created_at: ago(25 * HOUR) }), bots, {}, undefined, NOW)).toBe('bot-1:expired')
  })
  it('no steps for a message that woke no bot, an unsent one or a retracted one', () => {
    const bots = new Set(['bot-1'])
    expect(botStepsOf(sent({ wakes: ['agent-1'] }), bots, {}, undefined, NOW)).toBeUndefined()
    expect(botStepsOf(sent({ seq: 0 }), bots, {}, undefined, NOW)).toBeUndefined()
    expect(botStepsOf(sent({ retracted_at: ago(0) }), bots, {}, undefined, NOW)).toBeUndefined()
    expect(botStepsOf(sent(), new Set(), {}, undefined, NOW)).toBeUndefined()
  })
  it('no step for a bot added back after the message: its new read position does not speak for it', () => {
    const bots = new Set(['bot-1'])
    expect(botStepsOf(sent(), bots, { 'bot-1': 0 }, { 'bot-1': 23 }, NOW)).toBeUndefined()
    expect(botStepsOf(sent(), bots, { 'bot-1': 9 }, { 'bot-1': 4 }, NOW)).toBe('bot-1:waiting')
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

describe('adding members lists only this group\'s removed bots, under 外部接入', () => {
  const mine = (id: string) => contactWithProfile({ id, type: 'agent', display_name: id, owner_user_id: 'me' })
  const model = (returning: string[]) => pickerModel({
    contacts: [mine('agent-1'), mine('bot-here'), mine('bot-elsewhere')], currentUserId: 'me', devices: [], live: {},
    recentChats: new Map(), now: NOW, bots: { mine: new Set(['bot-here', 'bot-elsewhere']), returning: new Set(returning) },
  })
  it('a removed bot of this group is its own source; a bot of another group is no candidate', () => {
    const removed = model(['bot-here'])
    expect(removed.agents.map((entry) => entry.contact.id)).toEqual(['agent-1', 'bot-here'])
    expect(removed.sources.find((source) => source.kind === 'external')?.entries.map((entry) => entry.contact.id)).toEqual(['bot-here'])
    expect(removed.sourcesOf('bot-here')).toEqual(['external'])
    expect(removed.sources.flatMap((source) => source.kind === 'device' ? source.entries : []).map((entry) => entry.contact.id)).toEqual(['agent-1'])
  })
  it('no removed bot: no 外部接入 source', () => {
    const none = model([])
    expect(none.agents.map((entry) => entry.contact.id)).toEqual(['agent-1'])
    expect(none.sources.some((source) => source.kind === 'external')).toBe(false)
  })
})

describe('a message that woke bots only shows their steps, not the read ring', () => {
  it('bots only: no ring; a bot and an agent, or nobody: the ring stays', () => {
    const bots = new Set(['bot-1', 'bot-2'])
    expect(wakesOnlyBots({ wakes: ['bot-1', 'bot-2'] }, bots)).toBe(true)
    expect(wakesOnlyBots({ wakes: ['bot-1', 'agent-1'] }, bots)).toBe(false)
    expect(wakesOnlyBots({ wakes: [] }, bots)).toBe(false)
    expect(wakesOnlyBots({}, bots)).toBe(false)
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

describe('the connection instructions', () => {
  it.each(['zh-CN', 'en-US'])('%s: both addresses that hold the key, and their common start, come before the steps', (lng) => {
    const text = groupBotInstructions(i18n.getFixedT(lng, 'messaging'), 'Helper', '1:key')
    const root = /(https?:\/\/\S+\/functions\/v1\/bot-api)\/bot</.exec(text)![1]
    const intro = text.slice(0, text.indexOf('\n1. '))
    expect(intro).toContain(`${root}/bot<`)
    expect(intro).toContain(`${root}/file/bot<`)
    expect(intro).toMatch(new RegExp(`${root}/(?![a-z])`))
  })
})
