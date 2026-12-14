// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { RequestNotification } from '../../../../apps/desktop/src/lib/notification-center'
import { entryOf, markAllEntriesRead, markEntryRead, readEntries, setRequestNotifications, setNotificationAccount,
  subscribeEntries, unreadCount } from '../../../../apps/desktop/src/lib/notification-center'

const at = () => Date.now() - 60_000
const key = 'group-join-request:join-1'
const notice = (overrides: Partial<RequestNotification> = {}): RequestNotification => ({
  requestId: 'join-1', title: 'Test requester', detail: 'Wants to join “Test group”', at: at(), outcome: null, tab: 'g', ...overrides,
})

beforeEach(() => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('gugu.notification.centre')]
  localStorage.clear()
  setNotificationAccount('approver')
})

it('joins a single authorised pending row into the exact list and unread count the bell already reads', () => {
  const pending = notice()
  const published = vi.fn()
  const stop = subscribeEntries(published)
  try {
    setRequestNotifications('approver', 'group-join-request', [pending, pending])
    expect(readEntries()).toMatchObject([{ kind: 'group-join-request', key: `group-join-request:${pending.requestId}`, title: pending.title, detail: pending.detail, read: false }])
    expect(unreadCount()).toBe(1)
    expect(published).toHaveBeenCalledTimes(1)
    setRequestNotifications('approver', 'group-join-request', [pending])
    expect(published).toHaveBeenCalledTimes(1)
    markAllEntriesRead()
    setRequestNotifications('approver', 'group-join-request', [pending])
    expect(unreadCount()).toBe(0)
    expect(readEntries()).toHaveLength(1)
  } finally { stop() }
})

it('replaces an observed decision in place, but a fresh application can notify again', () => {
  const pending = notice()
  const time = Date.now()
  setRequestNotifications('approver', 'group-join-request', [pending], time)
  setRequestNotifications('approver', 'group-join-request', [{ ...pending, outcome: 'Accepted · Test group' }], time + 50)
  expect(unreadCount()).toBe(0)
  expect(readEntries()).toHaveLength(1)
  expect(entryOf(key)?.handled).toEqual({ outcome: 'Accepted · Test group', at: time + 50 })
  setRequestNotifications('approver', 'group-join-request', [{ ...pending, outcome: 'Accepted · Test group' }], time + 100)
  expect(entryOf(key)?.handled?.at).toBe(time + 50)
  setRequestNotifications('approver', 'group-join-request', [{ ...pending, at: time + 120 }], time + 150)
  expect(unreadCount()).toBe(1)
  expect(entryOf(key)?.handled).toBeUndefined()
})

it('never restores names, groups or a badge before the signed-in account gets an authorised snapshot', () => {
  const pending = notice()
  setRequestNotifications('approver', 'group-join-request', [pending])
  markEntryRead(key)
  expect(localStorage.getItem('gugu.notifications.v1:approver')).not.toMatch(/Test requester|Test group/)
  setNotificationAccount(null)
  setNotificationAccount('approver')
  expect(readEntries()).toEqual([])
  setRequestNotifications('unrelated', 'group-join-request', [pending])
  expect(readEntries()).toEqual([])
  setRequestNotifications('approver', 'group-join-request', [pending])
  expect(entryOf(key)?.title).toBe(pending.title)
  expect(unreadCount()).toBe(0)
})

it('hides requests while permission is unknown, removes revoked ones on a successful empty read, and never transfers accounts', () => {
  const pending = notice()
  setRequestNotifications('approver', 'group-join-request', [pending])
  markEntryRead(key)
  setRequestNotifications('approver', 'group-join-request', null)
  expect(readEntries()).toEqual([])
  setRequestNotifications('approver', 'group-join-request', [pending])
  expect(unreadCount()).toBe(0)
  setRequestNotifications('approver', 'group-join-request', [])
  expect(localStorage.getItem('gugu.notifications.v1:approver')).not.toContain(key)
  setNotificationAccount('requester')
  setRequestNotifications('approver', 'group-join-request', [pending])
  expect(readEntries()).toEqual([])
  expect(unreadCount()).toBe(0)
})

it('includes recent server decisions as read history without reviving expired ones', () => {
  const time = Date.now()
  setRequestNotifications('approver', 'group-join-request', [
    notice({ requestId: 'too-old', at: time - 8 * 86400_000, outcome: 'Declined' }),
    notice({ outcome: 'Accepted' }),
  ], time)
  expect(readEntries().map(entry => entry.key)).toEqual(['group-join-request:join-1'])
  expect(unreadCount()).toBe(0)
})

it('lists friend requests beside join requests: each kind from its own reading, one count, and the tab its row opens', () => {
  const join = notice()
  const friend = notice({ requestId: 'friend-1', title: 'Test friend', detail: 'Wants to add you as a contact', tab: 'f' })
  const time = Date.now()
  setRequestNotifications('approver', 'group-join-request', [join], time)
  setRequestNotifications('approver', 'friend-request', [friend], time)
  expect(readEntries()).toMatchObject([
    { kind: 'group-join-request', key: 'group-join-request:join-1', requestTab: 'g', read: false },
    { kind: 'friend-request', key: 'friend-request:friend-1', requestTab: 'f', title: 'Test friend', read: false },
  ])
  expect(unreadCount()).toBe(2)
  // An unknown friend reading hides friend requests only; an empty one removes them only.
  setRequestNotifications('approver', 'friend-request', null, time)
  expect(readEntries().map(entry => entry.key)).toEqual(['group-join-request:join-1'])
  setRequestNotifications('approver', 'friend-request', [friend], time)
  setRequestNotifications('approver', 'group-join-request', [], time)
  expect(readEntries().map(entry => entry.key)).toEqual(['friend-request:friend-1'])
  // Answered: the row stays, read, with the outcome, and leaves the count.
  setRequestNotifications('approver', 'friend-request', [{ ...friend, outcome: 'Added' }], time + 50)
  expect(unreadCount()).toBe(0)
  expect(entryOf('friend-request:friend-1')?.handled).toEqual({ outcome: 'Added', at: time + 50 })
  // The seen marks of both kinds come back for this account alone, without names.
  expect(localStorage.getItem('gugu.notifications.v1:approver')).not.toMatch(/Test friend|Test requester/)
  setNotificationAccount(null)
  setNotificationAccount('approver')
  expect(readEntries()).toEqual([])
  setRequestNotifications('approver', 'friend-request', [{ ...friend, outcome: 'Added' }], time + 100)
  expect(entryOf('friend-request:friend-1')?.handled?.at).toBe(time + 50)
})
