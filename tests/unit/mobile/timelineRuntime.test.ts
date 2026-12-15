import { describe, expect, it } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { TimelineBatch, TimelineRuntime, TimelineSnapshot } from '@gugu/session-core/session-record/contract'
import { applyBatch, applySnapshot, deriveAttention, emptyAgentWatchTimeline, prependOlder } from '@/components/session-watch/agent-watch-store'
import { splitActiveTurn } from '@gugu/session-core/session-record/runtime-turn'

const turn = (id: string, seq: number, ended: boolean): TranscriptTurn => ({
  id, seq, initiator: 'user', ...(ended ? { outcome: { kind: 'done' as const } } : {}),
  items: [{ kind: 'message', id: `${id}:ask`, seq: 0, role: 'user', text: id }],
} as TranscriptTurn)

const runtime = (extra: Partial<TimelineRuntime> = {}): TimelineRuntime =>
  ({ lifecycle: 'ready', activeTurnId: null, generating: false, backgroundCommandTaskIds: [], backgroundAgentCount: 0, ...extra })

const snapshot = (turns: TranscriptTurn[], told?: TimelineRuntime): TimelineSnapshot =>
  ({ cursor: { epoch: 'e', seq: 1 }, turns, settlements: [], hasOlder: false, ...(told ? { runtime: told } : {}) })

const batch = (seq: number, told?: TimelineRuntime): TimelineBatch =>
  ({ from: seq - 1, cursor: { epoch: 'e', seq }, turns: [], removedTurnIds: [], settlements: [], ...(told ? { runtime: told } : {}) })

describe('the running turn', () => {
  const turns = [turn('a', 1, true), turn('b', 2, false)]
  it('is the one the runtime names, wherever it is', () => {
    expect(splitActiveTurn([turn('a', 1, false), turn('b', 2, true)], 'a')).toEqual({ settled: [turn('b', 2, true)], active: turn('a', 1, false) })
  })
  it('is none when the runtime says none, even with an open last turn', () => {
    expect(splitActiveTurn(turns, null)).toEqual({ settled: turns, active: null })
  })
  it('is guessed from the last open turn only when no runtime says', () => {
    expect(splitActiveTurn(turns)).toEqual({ settled: [turns[0]], active: turns[1] })
  })
})

describe('attention from the runtime', () => {
  it('is running while the runtime works, with no turn of its own yet', () => {
    expect(deriveAttention(applySnapshot(emptyAgentWatchTimeline(), snapshot([turn('a', 1, true)], runtime({ lifecycle: 'working' }))))).toBe('running')
  })
  it('is done for an open record turn its runtime is not running', () => {
    expect(deriveAttention(applySnapshot(emptyAgentWatchTimeline(), snapshot([turn('a', 1, false)], runtime({ lifecycle: 'lost' }))))).toBe('done')
  })
  it('keeps reading the turns when the host does not say', () => {
    expect(deriveAttention(applySnapshot(emptyAgentWatchTimeline(), snapshot([turn('a', 1, false)])))).toBe('running')
  })
})

describe('a batch', () => {
  it('replaces the runtime reading whole, and clears it when the batch carries none', () => {
    const held = applySnapshot(emptyAgentWatchTimeline(), snapshot([turn('a', 1, false)], runtime({ lifecycle: 'working', activeTurnId: 'a' })))
    const ended = applyBatch(held, batch(2, runtime()))
    expect(ended.runtime).toEqual(runtime())
    expect(applyBatch(ended, batch(3)).runtime).toBeNull()
  })
  it('replayed late does not bring an older reading back', () => {
    const working = runtime({ lifecycle: 'working' })
    const held = applyBatch(applyBatch(applySnapshot(emptyAgentWatchTimeline(), snapshot([])), batch(2, working)), batch(3, runtime()))
    expect(held.cursor?.seq).toBe(3)
    expect(applyBatch(held, batch(2, working)).runtime).toEqual(runtime())
  })
})

describe('turns the host let go unwritten (its store failed)', () => {
  it('are said to be missing, through batches and older pages, until a snapshot without them', () => {
    const lost = applySnapshot(emptyAgentWatchTimeline(), { ...snapshot([turn('b', 600, true)]), olderLost: true })
    expect(lost).toMatchObject({ hasOlder: false, olderLost: true })
    expect(applyBatch(lost, batch(2))).toMatchObject({ olderLost: true })
    const paged = prependOlder(applySnapshot(emptyAgentWatchTimeline(), { ...snapshot([turn('b', 600, true)]), hasOlder: true }),
      { epoch: 'e', turns: [turn('a', 599, true)], hasOlder: false, olderLost: true })
    expect(paged).toMatchObject({ hasOlder: false, olderLost: true })
    expect(applySnapshot(lost, snapshot([turn('b', 600, true)])).olderLost).toBeUndefined()
  })
})
