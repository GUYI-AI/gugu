import { describe, expect, it } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { activeTurnWithInputs, projectPendingMessages, type PendingPrompt } from '@session-chat/state/pending-prompt'
import { projectSessionPendingDeliveries } from './pendingSessionDeliveries'

const id = '11111111-2222-4333-8444-555555555555'
const text = renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender', messageId: `msg:${id}`, at: '',
  chat: 'chat', chatKind: 'group', content: 'note' })
const queued: LifeView['pending']['items'][number] = { seq: 1, messageId: id, preview: 'note', text, kind: 'inbox-batch',
  state: 'queued', failure: null, sentAt: 150 }
const life = (rows: LifeView['pending']['items'], exited = false): LifeView => ({ sessionId: 's', version: 1,
  kind: exited ? 'dormant' : 'ready', stage: null, pending: { count: rows.length, items: rows }, hold: null, failure: null,
  lastExit: exited ? 'exited' : null, processExited: exited, nativeSession: null })
const running: TranscriptTurn = { id: 'a', seq: 1, initiator: 'user', startedAt: 100, items: [] }
const ended: TranscriptTurn = { ...running, outcome: { kind: 'done', reason: 'end_turn' } } as TranscriptTurn
const echo: TranscriptTurn = { ...ended, items: [{ kind: 'message', id: 'native', seq: 0, role: 'user', text }] } as TranscriptTurn

/**
 * Each step is one host view and transcript, as a surface sees them; the projection is fed back as the surface does.
 * Pending, as drawn: a row waiting to be received, or one in the waiting block below everything else.
 */
function project(steps: Array<{ view: LifeView; committed: TranscriptTurn[]; active?: TranscriptTurn }>) {
  let previous: PendingPrompt[] = []
  return steps.map(({ view, committed, active = null }) => {
    previous = projectSessionPendingDeliveries(previous, view, [...committed, ...(active ? [active] : [])])
    const drawn = projectPendingMessages(committed, active, previous)
    const tail = activeTurnWithInputs(drawn.active, null, drawn.waiting, drawn.committed)
    const turns = [...drawn.committed, ...(tail ? [tail] : [])]
    const status = (item: object) => 'sendStatus' in item ? (item.sendStatus as { state?: string } | undefined)?.state : undefined
    const rows = turns.flatMap(turn => turn.items.flatMap(item => item.kind === 'message' && item.text === text
      ? [{ block: turn.id.startsWith('pending:') && turn === tail, receiving: status(item) === 'receiving' }] : []))
    return { pending: rows.some(row => row.block || row.receiving), shown: rows.length }
  })
}

describe('pending = not yet delivered to the agent; delivered → it leaves', () => {
  it('injected mid-turn: pending while queued, out of pending once delivered, shown once', () => {
    expect(project([
      { view: life([queued]), committed: [], active: running },
      { view: life([]), committed: [], active: running },
    ])).toEqual([{ pending: true, shown: 1 }, { pending: false, shown: 1 }])
  })

  it('delivered at idle: out of pending at once, shown once', () => {
    expect(project([
      { view: life([queued]), committed: [ended] },
      { view: life([]), committed: [ended] },
    ])).toEqual([{ pending: true, shown: 1 }, { pending: false, shown: 1 }])
  })

  it('delivered before the engine exited: out of pending, shown once', () => {
    expect(project([
      { view: life([queued]), committed: [], active: running },
      { view: life([], true), committed: [running] },
    ])).toEqual([{ pending: true, shown: 1 }, { pending: false, shown: 1 }])
  })

  it('its native echo replaces it: still shown once', () => {
    expect(project([
      { view: life([queued]), committed: [ended] },
      { view: life([]), committed: [ended] },
      { view: life([]), committed: [echo] },
    ]).at(-1)).toEqual({ pending: false, shown: 1 })
  })

  it('stays pending while the host still holds it', () => {
    expect(project([
      { view: life([queued]), committed: [], active: running },
      { view: life([queued]), committed: [ended] },
    ]).at(-1)).toEqual({ pending: true, shown: 1 })
  })
})
