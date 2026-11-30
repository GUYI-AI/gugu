// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { besideLink } from '@/lib/guguLinks'

vi.mock('@/platform', () => ({ platform: { kind: 'web' } }))

/** A Ctrl/Cmd-clicked link: chats and sessions carry `beside` (the rows' open-beside path); everything else is followed as written. */
describe('besideLink', () => {
  it('marks a chat link beside', () => {
    expect(besideLink('gugu-chat://aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toEqual({ kind: 'chat', chatId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', beside: true })
  })
  it('marks a session link beside', () => {
    expect(besideLink('gugu://session/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).toEqual({ kind: 'session', sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', beside: true })
  })
  it('leaves the short form to its pill (SessionPill opens it with the click\'s modifier)', () => {
    expect(besideLink('session:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).toBe('session:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
  })
  it.each([
    'gugu-chat://aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'gugu-file://bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb?v=2',
    'https://example.org/prices',
  ])('leaves %s as written', (raw) => {
    expect(besideLink(raw)).toBe(raw)
  })
})
