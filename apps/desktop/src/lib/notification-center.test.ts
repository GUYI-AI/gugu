// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest'
import { addEntry, entryOf, markEntryRead, readEntries, setNotificationAccount } from './notification-center'

beforeEach(() => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('gugu.notification.centre')]
  localStorage.clear()
})

// The bug this rule ends: a host's repeated failure flipped the one entry of its session back to unread, at its old time.
it.each([
  ['an agent event', { key: 'agent:host/status-7', kind: 'agent' as const, tone: 'error' as const, agent: { deviceId: 'host', sessionId: 'lead' } }],
  ['a card leaving the deck', { key: 'card:update@1797500000000.1', kind: 'card' as const, tone: 'info' as const }],
  ['a password request', { key: 'password:request-1', kind: 'password' as const }],
])('%s, once read, stays as it was when the same key comes again unread with other words and time', (_, base) => {
  const at = Date.now() - 60_000
  addEntry({ ...base, title: 'Lead', detail: 'Error', at })
  markEntryRead(base.key)
  addEntry({ ...base, title: 'Renamed', detail: 'Something else', at: at + 30_000, read: false })
  expect(readEntries().filter(entry => entry.key === base.key)).toEqual([{ ...base, title: 'Lead', detail: 'Error', at, read: true }])
})

it('on sign-in the entries stored for the account win over the same keys written while signed out', () => {
  const at = Date.now() - 60_000
  setNotificationAccount('user-1')
  addEntry({ key: 'agent:host/status-1', kind: 'agent', title: 'Stored', at })
  markEntryRead('agent:host/status-1')
  setNotificationAccount(null)
  addEntry({ key: 'agent:host/status-1', kind: 'agent', title: 'Written while signed out', at: at + 1, read: false })
  addEntry({ key: 'agent:host/status-2', kind: 'agent', title: 'New while signed out', at: at + 2 })
  setNotificationAccount('user-1')
  expect(entryOf('agent:host/status-1')).toMatchObject({ title: 'Stored', at, read: true })
  expect(entryOf('agent:host/status-2')).toMatchObject({ title: 'New while signed out', read: false })
})
