import { describe, expect, it } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import type { PendingPrompt } from '@session-chat/state/pending-prompt'
import { projectSessionPendingDeliveries } from './pendingSessionDeliveries'

const life = (rows: LifeView['pending']['items']): LifeView => ({ sessionId: 's', version: 1, kind: 'ready', stage: null,
  pending: { count: rows.length, items: rows }, hold: null, failure: null, lastExit: null, nativeSession: null })
const queued = (messageId: string): LifeView['pending']['items'][number] => ({ seq: 1, messageId, preview: 'note', text: 'note',
  kind: 'session-direct', state: 'queued', failure: null })
const turn = (id: string, startedAt: number, end?: 'outcome' | 'hostEnd'): TranscriptTurn => ({
  id, seq: startedAt, initiator: 'user', startedAt, items: [],
  ...(end === 'outcome' ? { outcome: { kind: 'done', reason: 'end_turn' } } : end === 'hostEnd' ? { hostEnd: { at: startedAt + 1 } } : {}),
} as TranscriptTurn)

/** Runs the projection over successive host views and transcripts, as each surface does, feeding back what it kept. */
function project(steps: Array<{ rows: LifeView['pending']['items']; turns: TranscriptTurn[] }>): PendingPrompt[][] {
  let previous: PendingPrompt[] = []
  return steps.map(({ rows, turns }) => previous = projectSessionPendingDeliveries(previous, life(rows), turns))
}

describe('a delivery the agent took without a record echo', () => {
  it('leaves once the turn it was injected into ends', () => {
    const running = turn('a', 100)
    const [whileQueued, whileTaken, afterEnd] = project([
      { rows: [queued('m1')], turns: [running] },
      { rows: [], turns: [running] },
      { rows: [], turns: [turn('a', 100, 'outcome')] },
    ])
    expect(whileQueued.map(input => input.id)).toEqual(['m1'])
    expect(whileTaken.map(input => input.delivery?.state)).toEqual(['receiving'])
    expect(afterEnd).toEqual([])
  })

  it('leaves when the host ends a turn its record never closed', () => {
    const [, whileTaken, afterEnd] = project([
      { rows: [queued('m1')], turns: [turn('a', 100)] },
      { rows: [], turns: [turn('a', 100)] },
      { rows: [], turns: [turn('a', 100, 'hostEnd')] },
    ])
    expect(whileTaken).toHaveLength(1)
    expect(afterEnd).toEqual([])
  })

  it('taken at idle, waits for a turn after the one that had already ended', () => {
    const ended = turn('a', 100, 'outcome')
    const [, takenAtIdle, nextTurn] = project([
      { rows: [queued('m1')], turns: [ended] },
      { rows: [], turns: [ended] },
      { rows: [], turns: [ended, turn('b', 200)] },
    ])
    expect(takenAtIdle.map(input => input.id)).toEqual(['m1'])
    expect(nextTurn).toEqual([])
  })

  it('stays while the host still holds it, however many turns end', () => {
    const [, later] = project([
      { rows: [queued('m1')], turns: [turn('a', 100)] },
      { rows: [queued('m1')], turns: [turn('a', 100, 'outcome'), turn('b', 200, 'outcome')] },
    ])
    expect(later.map(input => input.id)).toEqual(['m1'])
  })
})
