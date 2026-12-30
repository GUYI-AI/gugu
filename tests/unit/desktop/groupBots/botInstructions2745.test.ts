import { describe, expect, it } from 'vitest'
import '../../../../apps/desktop/src/i18n/registerMessagingCatalog'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { groupBotInstructions } from '../../../../apps/desktop/src/lib/groups/groupBots'

// gugu-dev#2745 A platform that fills a stored key in only at registered addresses needs both of them, each up to the key:
// registering only the common start leaves out the literal `bot` before it, and the key is never filled in.
describe('the connection instructions', () => {
  it.each(['zh-CN', 'en-US'])('%s: both addresses that hold the key, and what to register of each, come before the steps', (lng) => {
    const text = groupBotInstructions(i18n.getFixedT(lng, 'messaging'), 'Helper', '1:key')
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
})
