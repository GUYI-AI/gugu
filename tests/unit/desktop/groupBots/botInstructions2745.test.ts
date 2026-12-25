import { describe, expect, it } from 'vitest'
import '../../../../apps/desktop/src/i18n/registerMessagingCatalog'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { groupBotInstructions } from '../../../../apps/desktop/src/lib/groups/groupBots'

// gugu-dev#2745 A platform that fills a stored key in only at registered addresses needs both of them.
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
