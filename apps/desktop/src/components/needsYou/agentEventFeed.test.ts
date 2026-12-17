import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { journalCursor, markEntryRead, readEntries, unreadCount } from '@/lib/notification-center'
import { ATTENTION_CURSOR_AHEAD, type AttentionEvent, type AttentionPage } from '@/session/shared/core/sessions/attentionEvents'
import { readAgentEvents } from './agentEventFeed'

// One session on its host, 2026-12-17 (UTC+8): every message it was given started a turn that failed about 0.2 s later,
// 13 times. Each failure is one `agent.status` row of the host's journal, written unseen.
const FAILED_AT = ['18:34:34', '18:34:58', '18:38:10', '18:56:00', '19:06:31', '19:31:41', '20:14:32', '20:24:07', '21:12:51',
  '21:31:28', '22:00:58', '22:10:31', '23:34:42'].map(time => Date.parse(`2026-12-17T${time}+08:00`))
const failure = (index: number, extra: Partial<AttentionEvent> = {}): AttentionEvent => ({ event_id: `status-${index}`, seq: 100 + index,
  at: FAILED_AT[index]!, session_id: 'lead-session', status: 'error', detail: null, unseen: true, title: 'Lead', agentUserId: 'lead', ...extra })
const page = (events: AttentionEvent[], cursor = events.at(-1)?.seq ?? 0): AttentionPage => ({ events, cursor, more: false })
const of = (device: string) => readEntries().filter(entry => entry.agent?.deviceId === device)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-12-18T00:00:00+08:00')) })
afterEach(() => { vi.useRealTimers() })

/** A host this bell already reads (its cursor before the 13 failures). */
async function met(device: string) {
  await readAgentEvents(device, async () => page([], 99))
  expect(journalCursor(device)).toBe(99)
}

it('13 failures are 13 notifications, each at its own time; one marked read stays read as the failures go on', async () => {
  await met('juma')
  await readAgentEvents('juma', async after => page(FAILED_AT.slice(0, 7).map((_, index) => failure(index)).filter(event => event.seq > after!)))
  markEntryRead('agent:juma/status-6')
  await readAgentEvents('juma', async after => page(FAILED_AT.map((_, index) => failure(index)).filter(event => event.seq > after!)))

  const entries = of('juma')
  expect(entries.map(entry => entry.at).sort()).toEqual(FAILED_AT)
  expect(entries.every(entry => entry.tone === 'error' && entry.agent?.sessionId === 'lead-session')).toBe(true)
  expect(entries.find(entry => entry.key === 'agent:juma/status-6')).toMatchObject({ read: true, at: FAILED_AT[6] })
  expect(entries.filter(entry => !entry.read)).toHaveLength(12)
  expect(journalCursor('juma')).toBe(112)
})

it('two failures while the bell was away are two notifications when it reads again', async () => {
  await met('away')
  await readAgentEvents('away', async () => page([failure(11), failure(12)]))
  expect(of('away').map(entry => [entry.at, entry.read])).toEqual([[FAILED_AT[11], false], [FAILED_AT[12], false]])
})

it('is born read when the host wrote it seen (an acknowledged quota repeat) or before hosts said (no unseen)', async () => {
  await met('seen')
  await readAgentEvents('seen', async () => page([failure(0, { unseen: false }), failure(1, { unseen: null }), failure(2)]))
  expect(of('seen').map(entry => entry.read)).toEqual([true, true, false])
})

it('meeting a host for the first time reads its last 7 days as history, read', async () => {
  const asked: (number | null)[] = []
  await readAgentEvents('first', async after => { asked.push(after); return page([failure(0), failure(1)]) })
  expect(asked).toEqual([null])
  expect(of('first').map(entry => entry.read)).toEqual([true, true])
  expect(unreadCount(of('first'))).toBe(0)
})

it('a cursor the host does not have (its journal was replaced) is an error, then the host is met afresh', async () => {
  await met('replaced')
  const asked: (number | null)[] = []
  await readAgentEvents('replaced', async after => {
    asked.push(after)
    if (after !== null) throw new Error(`${ATTENTION_CURSOR_AHEAD}: cursor ${after} is beyond this journal (last 3)`)
    return page([{ ...failure(0), seq: 3 }])
  })
  expect(asked).toEqual([99, null])
  expect(journalCursor('replaced')).toBe(3)
  expect(of('replaced').map(entry => entry.read)).toEqual([true])
})

it('any other failure to read is the caller\'s to show, and the cursor stays', async () => {
  await met('down')
  await expect(readAgentEvents('down', async () => { throw new Error('host unreachable') })).rejects.toThrow('host unreachable')
  expect(journalCursor('down')).toBe(99)
})

it('an event the host sends again (read again after a reset) leaves its notification as it was, read', async () => {
  await met('again')
  await readAgentEvents('again', async () => page([failure(6)]))
  markEntryRead('agent:again/status-6')
  await readAgentEvents('again', async () => page([failure(6, { title: 'Renamed', at: FAILED_AT[12]!, unseen: true })]))
  expect(of('again')).toMatchObject([{ key: 'agent:again/status-6', title: 'Lead', at: FAILED_AT[6], read: true }])
  expect(of('again')).toHaveLength(1)
})
