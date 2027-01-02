import { describe, expect, it } from 'vitest'
import '../../../../apps/desktop/src/i18n/registerMessagingCatalog'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { groupBotInstructions } from '../../../../apps/desktop/src/lib/groups/groupBots'

// gugu-dev#2745 A platform that fills a stored key in only at registered addresses needs both of them, each up to the key:
// registering only the common start leaves out the literal `bot` before it, and the key is never filled in.
describe('the connection instructions', () => {
  it.each(['zh-CN', 'en-US'])('%s: both addresses that hold the key, and what to register of each, come before the steps', (lng) => {
    const text = groupBotInstructions(i18n.getFixedT(lng, 'messaging'), { name: 'Helper', origin: null }, '1:key')
    const root = /(https?:\/\/\S+\/functions\/v1\/bot-api)\/bot</.exec(text)![1]
    const intro = text.slice(0, text.indexOf('\n1. '))
    expect(intro).toContain(`${root}/bot<`)
    expect(intro).toContain(`${root}/file/bot<`)
    expect(intro).toContain(`${root}/bot `)
    expect(intro).toContain(`${root}/file/bot `)
    expect(intro).not.toMatch(new RegExp(`${root}/(?![a-z])`))
    // The one method that takes a picture: a bot that tries sendPhoto is refused.
    expect(text).toMatch(/sendDocument[^\n]*sendPhoto/)
  })

  it.each(['zh-CN', 'en-US'])('%s: a bot from a market product is told only that product\'s way of staying online', (lng) => {
    const t = i18n.getFixedT(lng, 'messaging')
    const text = (origin: string | null) => groupBotInstructions(t, { name: 'Helper', origin }, '1:key')
    const muse = text('Muse')
    const dot = text('ChatGPT dot')
    const general = text(null)
    expect(muse).toContain('hasPending')
    expect(muse).toContain('sleep 840')
    expect(muse).not.toMatch(/grammY|sub-agent|子代理/)
    expect(dot).toMatch(/sub-agent|子代理/)
    expect(dot).not.toMatch(/hasPending|sleep 840|grammY|Muse|\/file\/bot /)
    for (const way of ['grammY', 'hasPending', 'sleep 840']) expect(general).toContain(way)
    // A wake task is given steps 2 to 6 alone: what adapts them to a platform, or spares a shared task, is inside them.
    const steps = (out: string) => out.slice(out.indexOf('\n2. '), out.indexOf('\n7. '))
    expect(steps(general)).toMatch(/25[^]*(no subtasks|没有子任务)[^]*(keep-awake|撑机)/)
    expect(steps(muse)).toMatch(/keep-awake|撑机/)
    expect(steps(muse)).not.toMatch(/no subtasks|没有子任务/)
    // Only the catalogue's own values pick a product: the field is free text for the agent tool.
    expect(text('muse')).toBe(general)
    for (const out of [muse, dot, general]) expect(out).not.toMatch(/\{\{|group\.bots\./)
  })
})
