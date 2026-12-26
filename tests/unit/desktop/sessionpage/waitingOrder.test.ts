import { afterEach, expect, it } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { createSessionTimeline, emptyRecordSource, type RecordEntry, type SessionRecordSource, type SessionTimeline } from '@gugu/session-core/session-record'
import { memoryTurnStore } from '../../../../packages/session-core/src/session-record/test-support'
import { applySnapshot, applyTimelineResult, emptyAgentWatchTimeline, prependOlder } from '@/components/session-watch/agent-watch-store'

// Desktop and phone both keep an open session in this store: what the host pushes must leave it in the host's own order.

const T0 = Date.UTC(2026, 11, 14, 7, 0, 0)
const disposers: Array<() => void | Promise<void>> = []
afterEach(async () => { while (disposers.length) await disposers.pop()!() })

const ran = (n: number, seq = 0): TranscriptTurn => ({ id: `S:source:ref-${n}`, referenceId: `source:ref-${n}`, seq, initiator: 'user',
  startedAt: T0 + n * 60_000, endedAt: T0 + n * 60_000 + 5_000, outcome: { kind: 'done', reason: 'end_turn' },
  items: [{ kind: 'message', id: `S:source:ref-${n}:user`, seq: 0, role: 'user', text: `question ${n}` }] } as TranscriptTurn)

const waits = (id: string, at: number) => ({ place: null, insert: { id, text: id, sentAt: T0 + at, delivery: { state: 'awaiting-choice' as const, returnable: true as const } } })

/** A session whose journal holds `count` turns: past 64 they leave memory for the store. */
async function session(count: number): Promise<SessionTimeline> {
  const locator = { harness: 'codex' as const, providerSessionId: 'S', roots: [] }
  const journal: SessionRecordSource = { locator: { ...locator, harness: 'gugu' },
    async start(events) {
      events.onEntries(Array.from({ length: count }, (_, n) => ({ key: `gugu:${n}`, at: ran(n).startedAt!, committed: ran(n) }) as RecordEntry))
    }, stop() {} }
  const timeline = await createSessionTimeline(emptyRecordSource(locator), { sessionId: 'S', newEpoch: () => 'e', journal, journalPrimary: true,
    turnStore: memoryTurnStore(), reopen: () => ({ source: emptyRecordSource(locator), journal }) })
  disposers.push(() => timeline.dispose())
  await timeline.archive?.()
  return timeline
}

/** The session as a page holds it: opened, scrolled to the top, then following what is pushed. */
async function openPage(timeline: SessionTimeline) {
  let state = applySnapshot(emptyAgentWatchTimeline(), await timeline.getSnapshot({ limit: 5 }))
  while (state.hasOlder) state = prependOlder(state, await timeline.getOlder({ beforeTurnId: state.turns[0]!.id, limit: 20 }))
  disposers.push(timeline.subscribe(state.cursor, (result) => { state = applyTimelineResult(state, result) }))
  return () => state.turns
}

const hostOrder = async (timeline: SessionTimeline) => {
  const turns: TranscriptTurn[] = []
  for await (const page of timeline.pages()) turns.push(...page)
  return turns
}
const names = (turns: readonly TranscriptTurn[]) => turns.map((turn) => turn.id.replace('S:source:', '').replace(/^pending:(.*):turn$/, '$1'))

it.each([['in memory', 4], ['across a stored segment', 64], ['after stored turns', 70]])('an open page keeps waiting messages in order as one is sent between them and one goes (%s)', async (_, count) => {
  const timeline = await session(count)
  // `z` and `a`: a page that falls back to the ids would turn them round.
  const last = (count - 1) * 60_000
  const first = waits('z', last + 1_000)
  const second = waits('b', last + 30_000)
  const between = waits('a', last + 20_000)
  timeline.syncInserts([first, second])
  const page = await openPage(timeline)
  expect(names(page()).slice(-2)).toEqual(['z', 'b'])

  timeline.syncInserts([first, second, between])
  await timeline.getSnapshot()
  expect(names(page()).slice(-3)).toEqual(['z', 'a', 'b'])
  expect(page().slice(-3).map((turn) => turn.ahead)).toEqual((await hostOrder(timeline)).slice(-3).map((turn) => turn.ahead))
  expect(new Set(page().slice(-3).map((turn) => turn.ahead)).size).toBe(3)

  timeline.syncInserts([second, between])
  await timeline.getSnapshot()
  expect(names(page()).slice(-2)).toEqual(['a', 'b'])
  expect(names(page())).toEqual(names(await hostOrder(timeline)))
})

it.each([['stored', 70], ['still in memory', 65]])('messages waiting before the first turn of a segment keep their order on an open page as the first goes (that turn %s)', async (_, count) => {
  const timeline = await session(count)
  // Turn 63 ends its segment: `z` and `b` were sent while it ran, `a` after it. All stand before turn 64.
  const sent = [waits('z', 63 * 60_000 + 1_000), waits('b', 63 * 60_000 + 3_000), waits('a', 63 * 60_000 + 30_000)]
  timeline.syncInserts(sent)
  const page = await openPage(timeline)
  const waiting = () => names(page()).filter((name) => !name.startsWith('ref-'))
  expect(waiting()).toEqual(['z', 'b', 'a'])
  timeline.syncInserts(sent.slice(1))
  await timeline.getSnapshot()
  expect(waiting()).toEqual(['b', 'a'])
  expect(names(page())).toEqual(names(await hostOrder(timeline)))
})

it('a runtime that counts from 0 again after a restore has its turn last, seen, and paged once', async () => {
  const timeline = await session(4)
  timeline.syncActiveTurn({ ...ran(9), seq: 0, endedAt: undefined, outcome: undefined } as TranscriptTurn)
  const whole = ['ref-0', 'ref-1', 'ref-2', 'ref-3', 'ref-9']
  expect((await hostOrder(timeline)).map((turn) => turn.seq)).toEqual([0, 1, 2, 3, 4])
  for (const limit of [1, 2, 50]) {
    let state = applySnapshot(emptyAgentWatchTimeline(), await timeline.getSnapshot({ limit }))
    expect(names(state.turns).at(-1)).toBe('ref-9')
    while (state.hasOlder) state = prependOlder(state, await timeline.getOlder({ beforeTurnId: state.turns[0]!.id, limit }))
    expect(names(state.turns)).toEqual(whole)
  }
})
