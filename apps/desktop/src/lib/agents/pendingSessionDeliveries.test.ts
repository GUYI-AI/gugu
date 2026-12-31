import { expect, it } from 'vitest'
import { withPageRows } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { hostRowPrompts } from './pendingSessionDeliveries'

type Row = LifeView['pending']['items'][number]
const row = (messageId: string, extra: Partial<Row>): Row => ({ seq: 1, messageId, preview: 'words', text: 'words', kind: 'session-direct', sentAt: 5,
  state: 'unknown', failure: null, resendable: true, discardable: true, ...extra })
const view = (...items: Row[]) => ({ sessionId: 's', version: 1, kind: 'dormant', hold: null, pending: { count: 0, items } }) as unknown as LifeView
/** A turn of the history that shows message `m1`, under an id of its own. */
const turn = { id: 'turn-1', seq: 0, initiator: 'user', startedAt: 10, items: [{ kind: 'message', id: 'copy-of-m1', seq: 0, role: 'user', text: 'words',
  _meta: { guguClientMessageId: 'm1' } }] } as unknown as TranscriptTurn
const page = (rows: LifeView, committed: TranscriptTurn[], hostDraws: boolean) => withPageRows({ committed, active: null }, hostRowPrompts(rows, committed, undefined, true, hostDraws))
const status = (turns: readonly TranscriptTurn[]) => (turns[0]!.items[0] as { sendStatus?: object }).sendStatus

// A turn drawn from the host's own copy says a message was sent, not that the agent has it: the person can act on it there.
it.each(['unknown', 'failed'] as const)('says of a message the history shows that it is %s, to be sent again or let go by its own id', (state) => {
  for (const hostDraws of [true, false]) {
    const drawn = page(view(row('m1', { state, failure: 'gone', inHistory: 'shown' })), [turn], hostDraws)
    expect(status(drawn.committed)).toMatchObject({ state, retryable: true, input: 'm1' })
    expect(drawn.waiting).toEqual([])
  }
})

it('draws no second one: not while its turn is on an older page, and not before the history was looked through', () => {
  for (const inHistory of ['shown', 'unread'] as const) for (const hostDraws of [true, false]) {
    expect(page(view(row('m1', { inHistory })), [], hostDraws).waiting).toEqual([])
  }
  // Nothing is concluded of it yet: the turn that shows it may be the agent's own record.
  expect(status(page(view(row('m1', { inHistory: 'unread' })), [turn], true).committed)).toBeUndefined()
})

it('leaves a row no turn shows to the host that draws it, and draws it for one that does not', () => {
  expect(page(view(row('m1', {})), [], true).waiting).toEqual([])
  expect(page(view(row('m1', { sentAt: 20 })), [], false).waiting).toMatchObject([{ id: 'm1', delivery: { state: 'unknown' } }])
})
