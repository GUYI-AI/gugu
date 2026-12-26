// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { RequestNotification } from '../../../../apps/desktop/src/lib/notification-center'
import { entryOf, markAllEntriesRead, markEntryRead, readEntries, setOrganizationRequestNotifications, setRequestNotifications,
  setNotificationAccount, subscribeEntries, unreadCount } from '../../../../apps/desktop/src/lib/notification-center'

const at = () => Date.now() - 60_000
const key = 'group-join-request:join-1'
const notice = (overrides: Partial<RequestNotification> = {}): RequestNotification => ({
  key: 'group-join-request:join-1', title: 'Test requester', detail: 'Wants to join “Test group”', at: at(), outcome: null, ...overrides,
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

it('a decision makes the request read, as it was; a fresh application can notify again', () => {
  const pending = notice()
  const time = Date.now()
  setRequestNotifications('approver', [pending], [], time)
  setRequestNotifications('approver', [{ ...pending, outcome: 'Accepted · Test group' }], [], time + 50)
  expect(unreadCount()).toBe(0)
  expect(readEntries()).toMatchObject([{ key, title: pending.title, detail: pending.detail, read: true }])
  setRequestNotifications('approver', [{ ...pending, at: time + 120 }], [], time + 150)
  expect(unreadCount()).toBe(1)
  expect(entryOf(key)).toMatchObject({ at: time + 120, read: false })
})

it('never restores names, groups or a badge before the signed-in account gets an authorised snapshot', () => {
  const pending = notice()
  setRequestNotifications('approver', [pending])
  markEntryRead(key)
  expect(localStorage.getItem('gugu.notifications.v2:approver')).not.toMatch(/Test requester|Test group/)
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
  setRequestNotifications('approver', [], ['group-join-request'])
  expect(readEntries()).toEqual([])
  setRequestNotifications('approver', [pending])
  expect(unreadCount()).toBe(0)
  setRequestNotifications('approver', [])
  expect(localStorage.getItem('gugu.notifications.v2:approver')).not.toContain(key)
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
  ], [], time)
  expect(readEntries().map(entry => entry.key)).toEqual(['group-join-request:join-1'])
  expect(unreadCount()).toBe(0)
})

it('a list that cannot be read keeps its own read marks and leaves the other lists in the bell', () => {
  const joining = notice()
  const invitation = notice({ key: 'group-invitation:inv-1' })
  setRequestNotifications('approver', [joining, invitation])
  markAllEntriesRead()
  setRequestNotifications('approver', [invitation], ['group-join-request'])
  expect(readEntries().map(entry => entry.key)).toEqual(['group-invitation:inv-1'])
  setRequestNotifications('approver', [joining, invitation])
  expect(unreadCount()).toBe(0)
})

it('keeps the organization rows and 「新的请求」 apart: neither removes the other’s rows or read marks', () => {
  const joining = notice()
  const asked = notice({ key: 'organization-request:ask-1', title: 'Test member', detail: 'Asks for credits', section: 'approvals' })
  setRequestNotifications('approver', [joining])
  setOrganizationRequestNotifications('approver', [asked])
  expect(unreadCount()).toBe(2)
  markAllEntriesRead()
  setRequestNotifications('approver', [], ['group-join-request'])
  expect(readEntries().map(entry => entry.key)).toEqual([asked.key])
  setRequestNotifications('approver', [])
  setRequestNotifications('approver', [joining])
  setOrganizationRequestNotifications('approver', null)
  expect(readEntries().map(entry => entry.key)).toEqual([joining.key])
  setOrganizationRequestNotifications('approver', [asked])
  expect(entryOf(asked.key)).toMatchObject({ section: 'approvals', read: true })
  expect(localStorage.getItem('gugu.notifications.v2:approver')).not.toMatch(/Test member|Asks for credits/)
})
