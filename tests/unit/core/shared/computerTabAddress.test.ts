import { describe, expect, it } from 'vitest'
import { computerTabLink, parseComputerTabLink, parseGuguLink } from '@gugu/core/shared/ui/guguLink'

describe('host-only scoped tab references', () => {
  it('round trips the same tab id in a session and a room without confusing scope', () => {
    const session = { kind: 'session', id: 'session-a', tabId: 'tab-zero' } as const
    const room = { kind: 'chat', id: 'group-a', tabId: 'tab-zero' } as const
    expect(computerTabLink(session)).toBe('gugu-session://session-a/tab/tab-zero')
    expect(computerTabLink(room)).toBe('gugu-chat://group-a/tab/tab-zero')
    expect(parseComputerTabLink(computerTabLink(session))).toEqual(session)
    expect(parseComputerTabLink(computerTabLink(room))).toEqual(room)
  })
  it('treats neither old message links nor URL credentials/suffixes as a tab address', () => {
    const room = 'f2c1f3a4-fb08-4dcf-a53a-d2d710c57d4e'
    const message = '4420828a-aaa1-4e6b-bfb2-3a0a5b47a9d2'
    const messageLink = 'gugu-chat://' + room + '/' + message
    expect(parseGuguLink(messageLink)).toMatchObject({ kind: 'chat', chatId: room, messageId: message })
    for (const bad of [messageLink, 'gugu-session://a:2/tab/b', 'gugu-session://u@a/tab/b', 'gugu-chat://a/tab/b#x',
      'gugu-chat://a/tab/a%2Fb', 'gugu-chat://a/tab/../b', 'gugu-chat://a/tab/b?q=x', 'gugu-chat://a/tab/b' + String.fromCharCode(10)]) {
      expect(parseComputerTabLink(bad)).toBeNull()
    }
    expect(parseGuguLink('gugu-chat://' + room + '/tab/tab-zero')).toBeNull()
  })
})
