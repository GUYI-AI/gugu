import { afterEach, expect, it, vi } from 'vitest'
import {
  createTeamForegroundApi, followMemberForeground, memberActivityLabel, MEMBER_ACTIVITY_RPC,
  MEMBER_ACTIVITY_UNAVAILABLE, MEMBER_HEARTBEAT_RPC, MINUTE_MS, watchMemberForeground,
} from '../../../../apps/desktop/src/features/team/foregroundActivity'
import { TeamApiError } from '../../../../apps/desktop/src/features/team/errors'

afterEach(() => vi.useRealTimers())

it('stays online for two hours in front, shows seven minutes ago in background, and beats on refocus', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 10, 12))
  let foreground = (_value: boolean): void => {}, recorded: string | undefined
  const record = vi.fn(async () => { recorded = new Date().toISOString(); return true })
  const unsubscribed = vi.fn()
  const stop = followMemberForeground(follow => { foreground = follow; return unsubscribed }, record, async () => null)
  expect(record).not.toHaveBeenCalled()
  foreground(true)
  expect(record).toHaveBeenCalledTimes(1)
  for (let minute = 0; minute < 120; minute++) {
    await vi.advanceTimersByTimeAsync(MINUTE_MS)
    expect(memberActivityLabel(recorded, Date.now())).toEqual({ kind: 'online' })
  }
  expect(record).toHaveBeenCalledTimes(25)
  foreground(false)
  await vi.advanceTimersByTimeAsync(6 * MINUTE_MS)
  expect(memberActivityLabel(recorded, Date.now())).toEqual({ kind: 'online' })
  await vi.advanceTimersByTimeAsync(1)
  expect(memberActivityLabel(recorded, Date.now())).toEqual({ kind: 'minutes', count: 6 })
  await vi.advanceTimersByTimeAsync(MINUTE_MS - 1)
  expect(memberActivityLabel(recorded, Date.now())).toEqual({ kind: 'minutes', count: 7 })
  expect(record).toHaveBeenCalledTimes(25)
  foreground(true)
  foreground(true)
  expect(record).toHaveBeenCalledTimes(26)
  expect(memberActivityLabel(recorded, Date.now())).toEqual({ kind: 'online' })
  stop()
  await vi.advanceTimersByTimeAsync(5 * MINUTE_MS)
  expect(record).toHaveBeenCalledTimes(26)
  expect(unsubscribed).toHaveBeenCalledTimes(1)
})

it('requires native foreground plus a visible, focused mobile WebView and ignores web/headless targets', () => {
  let active = (_value: boolean): void => {}
  const window = new EventTarget(), page = new EventTarget()
  let visible = true, focused = false
  const doc = Object.assign(page, { defaultView: window, hasFocus: () => focused })
  Object.defineProperty(doc, 'visibilityState', { get: () => visible ? 'visible' : 'hidden' })
  const subscribeAppActive = vi.fn((follow: typeof active) => { active = follow; return () => {} })
  const follow = vi.fn()
  watchMemberForeground({ kind: 'web', subscribeAppActive }, doc as unknown as Document, follow)()
  expect(subscribeAppActive).not.toHaveBeenCalled()
  const close = watchMemberForeground({ kind: 'capacitor', subscribeAppActive }, doc as unknown as Document, follow)
  active(true)
  expect(follow).toHaveBeenLastCalledWith(false)
  focused = true
  window.dispatchEvent(new Event('focus'))
  expect(follow).toHaveBeenLastCalledWith(true)
  active(false) // Android background-watch can keep the WebView visible and focused.
  expect(follow).toHaveBeenLastCalledWith(false)
  visible = false
  active(true)
  expect(follow).toHaveBeenLastCalledWith(false)
  visible = true
  page.dispatchEvent(new Event('visibilitychange'))
  expect(follow).toHaveBeenLastCalledWith(true)
  close()
  const calls = follow.mock.calls.length
  active(false)
  window.dispatchEvent(new Event('blur'))
  expect(follow).toHaveBeenCalledTimes(calls)
})

it('stops the cadence on an uninstalled backend and does not replay after a failure', async () => {
  vi.useFakeTimers()
  let foreground = (_value: boolean): void => {}
  const record = vi.fn().mockRejectedValueOnce(Error('temporary failure')).mockResolvedValue(null)
  const stop = followMemberForeground(follow => { foreground = follow; return () => {} }, record, async () => null)
  foreground(true)
  await vi.advanceTimersByTimeAsync(4 * MINUTE_MS)
  expect(record).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(MINUTE_MS)
  expect(record).toHaveBeenCalledTimes(2)
  foreground(false)
  foreground(true)
  await vi.advanceTimersByTimeAsync(15 * MINUTE_MS)
  expect(record).toHaveBeenCalledTimes(2)
  stop()
})

it('uses the exact RPC names and arguments, keeps no data distinct from a denied read, and fails closed for foreign response rows', async () => {
  const rpc = vi.fn().mockResolvedValueOnce(false)
    .mockResolvedValueOnce([{ member_id: 'A', last_foreground_active_at: null }])
    .mockRejectedValueOnce(new TeamApiError(MEMBER_ACTIVITY_UNAVAILABLE))
    .mockRejectedValueOnce(new TeamApiError('not_authorized'))
    .mockResolvedValueOnce([{ member_id: 'B', last_foreground_active_at: new Date().toISOString() }])
  const api = createTeamForegroundApi(rpc)
  expect(await api.recordMemberHeartbeat()).toBe(false)
  expect(rpc).toHaveBeenNthCalledWith(1, MEMBER_HEARTBEAT_RPC, {}, undefined)
  expect(await api.memberForegroundActivity(['A'])).toEqual({ A: null })
  expect(rpc).toHaveBeenNthCalledWith(2, MEMBER_ACTIVITY_RPC, { p_member_ids: ['A'] }, undefined)
  expect(await api.memberForegroundActivity(['A'])).toBeNull()
  await expect(api.memberForegroundActivity(['A'])).rejects.toMatchObject({ code: 'not_authorized' })
  await expect(api.memberForegroundActivity(['A'])).rejects.toMatchObject({ field: 'member activity' })
})

it('uses elapsed hours on the current local day, then the shared calendar day boundary', () => {
  const now = new Date(2026, 11, 10, 14).getTime()
  const sameDay = new Date(2026, 11, 10, 11)
  const yesterday = new Date(2026, 11, 9, 22)
  const earlier = new Date(2026, 11, 8, 22)
  expect(memberActivityLabel(undefined, now)).toEqual({ kind: 'missing' })
  expect(memberActivityLabel(sameDay.toISOString(), now)).toEqual({ kind: 'hours', count: 3 })
  expect(memberActivityLabel(yesterday.toISOString(), now)).toEqual({ kind: 'yesterday' })
  expect(memberActivityLabel(earlier.toISOString(), now)).toEqual({ kind: 'date', date: earlier })
})


it('anchors a throttled 03:59 return to the last accepted 00:00 heartbeat, not 08:59', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 10, 12))
  const initial = Date.now()
  let foreground = (_value: boolean): void => {}
  const times: number[] = []
  const record = vi.fn(async () => { times.push(Date.now() - initial); return times.length !== 2 })
  const readMine = vi.fn(async () => null)
  const stop = followMemberForeground(follow => { foreground = follow; return () => {} }, record, readMine)
  foreground(true)
  await vi.advanceTimersByTimeAsync(0)
  foreground(false)
  await vi.advanceTimersByTimeAsync(239_000)
  foreground(true)
  await vi.advanceTimersByTimeAsync(60_999)
  expect(times).toEqual([0, 239_000])
  await vi.advanceTimersByTimeAsync(1)
  expect(times).toEqual([0, 239_000, 300_000])
  expect(readMine).not.toHaveBeenCalled()
  stop()
})

it('uses one authoritative read after a throttled cold return from another device', async () => {
  vi.useFakeTimers()
  const initial = new Date(2026, 11, 10, 12).getTime()
  vi.setSystemTime(initial + 239_000)
  let foreground = (_value: boolean): void => {}
  const times: number[] = []
  const record = vi.fn(async () => { times.push(Date.now() - initial); return times.length > 1 })
  const readMine = vi.fn(async () => new Date(initial).toISOString())
  const stop = followMemberForeground(follow => { foreground = follow; return () => {} }, record, readMine)
  foreground(true)
  await vi.advanceTimersByTimeAsync(60_999)
  expect(times).toEqual([239_000])
  expect(readMine).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(times).toEqual([239_000, 300_000])
  expect(readMine).toHaveBeenCalledTimes(1)
  stop()
})
