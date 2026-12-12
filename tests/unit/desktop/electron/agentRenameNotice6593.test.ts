import { describe, expect, it } from 'vitest'
import { AGENT_RENAME_NOTICE_KEY, tellAgentItWasRenamed, type DeferToSession } from '../../../../apps/desktop/electron/sessionpage/agent-rename-notice'

// #6593 改 agent 名(社交身份)⇒ 告诉它自己的会话。走「附带」(session-deferred-messages.ts):在跑就当场送,不在跑就存下、
// 等它下一次进入运行中。附带自己的存储与送达在 session-deferred-messages 的测试里;这里读的是交给它的那一条。
describe('telling an agent its display name changed', () => {
  it('defers a 咕咕 system notice to its own session, under one key so the latest name wins', () => {
    const deferred: Array<Parameters<DeferToSession>[0]> = []
    const defer: DeferToSession = (input) => { deferred.push(input) }
    tellAgentItWasRenamed(defer, { sessionId: 'S', agentUserId: 'A', displayName: '小研究员' })
    tellAgentItWasRenamed(defer, { sessionId: 'S', agentUserId: 'A', displayName: '大研究员' })
    expect(deferred.map(one => [one.sessionId, one.key])).toEqual([['S', AGENT_RENAME_NOTICE_KEY], ['S', AGENT_RENAME_NOTICE_KEY]])
    expect(deferred[1]!.text).toMatch(/^<gugu_delivery route="system" from="Gugu" from_id="system:gugu" msg="msg:/)
    expect(deferred[1]!.text).toContain('Your display name is now "大研究员"')
    expect(deferred[1]!.text).toContain('there is no one to reply to')
    expect(deferred[0]!.id).not.toBe(deferred[1]!.id)
  })
})
