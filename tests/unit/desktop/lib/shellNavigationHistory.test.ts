import { expect, it } from 'vitest'
import { ShellNavigationHistory, type ShellLocation } from '../../../../apps/desktop/src/lib/session/shellNavigationHistory'

it('skips a return to the current chat in both directions without erasing unavailable stops', () => {
  const history = new ShellNavigationHistory()
  const a = { tab: 'chats', chatId: 'a' } as const
  const b = { tab: 'chats', chatId: 'b' } as const
  const contacts = { tab: 'contacts' } as const
  const withoutB = (location: ShellLocation) => location.tab !== 'chats' || location.chatId !== 'b'
  for (const place of [contacts, a, b, { ...a }]) history.record(place)

  expect(history.back(withoutB)).toEqual(contacts)
  history.record(contacts)
  expect(history.forward(withoutB)).toEqual(a)
  history.record(a)
  expect(history.canGoForward(withoutB)).toBe(false)
  expect(history.forward(withoutB)).toBeNull()
  expect(history.forward(() => true)).toEqual(b)
})
