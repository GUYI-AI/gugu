// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { RequestNotification } from '../../../../apps/desktop/src/lib/notification-center'
import { entryOf, markAllEntriesRead, markEntryRead, readEntries, setRequestNotifications, setNotificationAccount,
  subscribeEntries, unreadCount } from '../../../../apps/desktop/src/lib/notification-center'

const at = () => Date.now() - 60_000
const key = 'group-join-request:join-1'
const notice = (overrides: Partial<RequestNotification> = {}): RequestNotification => ({
  key: 'group-join-request:join-1', tab: 'g', title: 'Test requester', detail: 'Wants to join “Test group”', at: at(), outcome: null, ...overrides,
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
    setRequestNotifications('approver', [pending, pending])
    expect(readEntries()).toMatchObject([{ kind: 'group-join-request', key: pending.key, title: pending.title, detail: pending.detail, read: false }])
    expect(unreadCount()).toBe(1)
    expect(published).toHaveBeenCalledTimes(1)
    setRequestNotifications('approver', [pending])
    expect(published).toHaveBeenCalledTimes(1)
    markAllEntriesRead()
    setRequestNotifications('approver', [pending])
    expect(unreadCount()).toBe(0)
    expect(readEntries()).toHaveLength(1)
  } finally { stop() }
})

it('replaces an observed decision in place, but a fresh application can notify again', () => {
  const pending = notice()
  const time = Date.now()
  setRequestNotifications('approver', [pending], time)
  setRequestNotifications('approver', [{ ...pending, outcome: 'Accepted · Test group' }], time + 50)
  expect(unreadCount()).toBe(0)
  expect(readEntries()).toHaveLength(1)
  expect(entryOf(key)?.handled).toEqual({ outcome: 'Accepted · Test group', at: time + 50 })
  setRequestNotifications('approver', [{ ...pending, outcome: 'Accepted · Test group' }], time + 100)
  expect(entryOf(key)?.handled?.at).toBe(time + 50)
  setRequestNotifications('approver', [{ ...pending, at: time + 120 }], time + 150)
  expect(unreadCount()).toBe(1)
  expect(entryOf(key)?.handled).toBeUndefined()
})

it('never restores names, groups or a badge before the signed-in account gets an authorised snapshot', () => {
  const pending = notice()
  setRequestNotifications('approver', [pending])
  markEntryRead(key)
  expect(localStorage.getItem('gugu.notifications.v1:approver')).not.toMatch(/Test requester|Test group/)
  setNotificationAccount(null)
  setNotificationAccount('approver')
  expect(readEntries()).toEqual([])
  setRequestNotifications('unrelated', [pending])
  expect(readEntries()).toEqual([])
  setRequestNotifications('approver', [pending])
  expect(entryOf(key)?.title).toBe(pending.title)
  expect(unreadCount()).toBe(0)
})

it('hides requests while permission is unknown, removes revoked ones on a successful empty read, and never transfers accounts', () => {
  const pending = notice()
  setRequestNotifications('approver', [pending])
  markEntryRead(key)
  setRequestNotifications('approver', null)
  expect(readEntries()).toEqual([])
  setRequestNotifications('approver', [pending])
  expect(unreadCount()).toBe(0)
  setRequestNotifications('approver', [])
  expect(localStorage.getItem('gugu.notifications.v1:approver')).not.toContain(key)
  setNotificationAccount('requester')
  setRequestNotifications('approver', [pending])
  expect(readEntries()).toEqual([])
  expect(unreadCount()).toBe(0)
})

it('includes recent server decisions as read history without reviving expired ones', () => {
  const time = Date.now()
  setRequestNotifications('approver', [
    notice({ key: 'group-join-request:too-old', at: time - 8 * 86400_000, outcome: 'Declined' }),
    notice({ outcome: 'Accepted' }),
  ], time)
  expect(readEntries().map(entry => entry.key)).toEqual(['group-join-request:join-1'])
  expect(unreadCount()).toBe(0)
})
