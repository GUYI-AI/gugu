import { describe, expect, it } from 'vitest'
import type { HostPendingRow, SessionInput } from '../sessionInput'
import { activeTurnWithInputs, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { DELIVERY_META } from '@gugu/session-core/session-record/contract'
import { insertTurnId } from '@gugu/session-core/session-record/inserts'
import { projectSenderSessionInputs, projectSessionPendingInput, senderInputDelivery } from './pendingSessionInput'

const input = (id: string, extra: Partial<SessionInput> = {}): SessionInput => ({
  id, accountId: 'a', deviceId: null, sessionId: 's', text: id, createdAt: 1, queued: false, ...extra })

describe('a session input waiting behind another in its lane', () => {
  it('is drawn after the one drawn as the next turn until its host holds it', () => {
    // The first one's files are still going up: the lane holds the others on this device.
    const sender = [input('big', { heldFiles: [{ id: 'f', name: 'big.txt' }] }), input('a7'), input('b7')]
    const drawn = projectSessionPendingInput(null, sender, [], [], false)
    expect(drawn?.id).toBe('big')
    expect(projectSenderSessionInputs(sender, [], [], drawn!.id).map(prompt => [prompt.id, prompt.delivery?.state]))
      .toEqual([['a7', 'sending'], ['b7', 'sending']])
    // One its host holds is its host row's to draw.
    expect(projectSenderSessionInputs(sender, [{ messageId: 'a7' } as never], [], 'big').map(prompt => prompt.id)).toEqual(['b7'])
  })
})

describe('senderInputDelivery', () => {
  const failure = { code: 'send-failed' as const, message: 'egress timeout' }

  it('shows an input not answered after its attempts as not sent, with its resend', () => {
    expect(senderInputDelivery(input('x', { failure, undelivered: true }))).toMatchObject({ state: 'failed', retryable: true })
    expect(senderInputDelivery(input('x', { failure }))).toMatchObject({ state: 'waiting' })
  })

  it('offers no resend when its files must be chosen again', () => {
    expect(senderInputDelivery(input('x', { failure: { ...failure, needsFile: true }, admission: 'rejected' })))
      .toMatchObject({ state: 'failed', retryable: false })
  })
})

// On a host that draws the messages it holds in its timeline, its life row names an input before the timeline shows it
// (they come by two channels), and the timeline shows it in its own insert turn before the agent's turn starts. The
// sender's copy holds the input's place until the agent's turn takes it over, or the host settles it where no run
// follows, so the message is one row and the turn it starts one process row all along (none in between: the transcript
// scrolled back and forth by their height on every send).
describe('an input handed from its sender\'s copy to a host that draws it in the timeline', () => {
  const sent: PendingPrompt = { id: 'm1', text: 'hello', sentAt: 1, held: true, delivery: { state: 'sending' } }
  const hostRow = { messageId: 'm1' } as HostPendingRow
  const asked = (delivery?: object) => ({ kind: 'message', id: 'm1', seq: 0, role: 'user', text: 'hello',
    _meta: { guguClientMessageId: 'm1', ...(delivery ? { [DELIVERY_META]: delivery } : {}) } })
  /** The timeline's own turn for the input, before the agent's turn has it. */
  const inserted = (delivery: object = { state: 'receiving' }): TranscriptTurn =>
    ({ id: insertTurnId('m1'), seq: 3, initiator: 'user', items: [asked(delivery)] }) as TranscriptTurn
  /** The agent's turn that took it. */
  const running: TranscriptTurn = { id: 'turn-4', seq: 4, initiator: 'user', items: [asked()] } as TranscriptTurn
  /** How the transcript draws the input: its message rows, and the live turn (with its process row) beside history. */
  const drawn = (committed: TranscriptTurn[], active: TranscriptTurn | null, copy: PendingPrompt | null) => {
    const live = activeTurnWithInputs(active, copy, [], committed)
    const messages = [...committed, ...(live ? [live] : [])].flatMap(turn => turn.items)
      .filter(item => item.kind === 'message' && item.role === 'user' && item.id === 'm1').length
    return { messages, processRows: live ? 1 : 0 }
  }
  const step = (copy: PendingPrompt | null, host: HostPendingRow[], committed: TranscriptTurn[], active: TranscriptTurn | null) =>
    projectSessionPendingInput(copy, [], host, [...committed, ...(active ? [active] : [])], true)
  const once = { messages: 1, processRows: 1 }

  it('keeps the copy until the agent\'s turn takes the input over, one message and one process row at each step', () => {
    const acked = step(sent, [], [], null)
    expect(acked).toMatchObject({ id: 'm1', delivery: { state: 'receiving' } })
    expect(drawn([], null, acked)).toEqual(once)
    // The host row names it; the timeline has not shown it.
    const named = step(acked, [hostRow], [], null)
    expect(named?.id).toBe('m1')
    expect(drawn([], null, named)).toEqual(once)
    // The timeline shows it in its insert turn: the copy stays for the process row only.
    const echoed = step(named, [hostRow], [inserted()], null)
    expect(echoed?.id).toBe('m1')
    expect(drawn([inserted()], null, echoed)).toEqual(once)
    // The agent's turn has it: within the read that brings it the copy still stands, drawn once, then goes.
    expect(drawn([], running, echoed)).toEqual(once)
    const gone = step(echoed, [], [], running)
    expect(gone).toBeNull()
    expect(drawn([], running, gone)).toEqual(once)
  })

  it.each([
    ['failed', { state: 'failed', resendable: true, failure: 'refused' }],
    ['unknown', { state: 'unknown', resendable: false, failure: null }],
    ['held for the person\'s choice', { state: 'awaiting-choice' }],
  ])('lets the copy go when the host settles it %s, where no run follows', (_name, delivery) => {
    expect(step({ ...sent, delivery: { state: 'receiving' } }, [hostRow], [inserted(delivery)], null)).toBeNull()
  })

  it('keeps the copy, once, while the timeline does not come', () => {
    let copy: PendingPrompt | null = sent
    for (const host of [[], [hostRow], [hostRow], [], []]) {
      copy = step(copy, host, [], null)
      expect(copy?.id).toBe('m1')
      expect(drawn([], null, copy)).toEqual(once)
    }
  })

  // Stopped and deleted from elsewhere while this page's link was down: it hears only that the row is gone.
  it('lets the copy go once its host, at rest, no longer holds it; not before its host held it, nor while a run may have it', () => {
    const at = (copy: PendingPrompt | null, host: HostPendingRow[], atRest: boolean) => projectSessionPendingInput(copy, [], host, [], true, atRest)
    const acked = at(sent, [], true)
    expect(acked?.id, 'acknowledged, its row not seen yet').toBe('m1')
    const named = at(acked, [{ ...hostRow, seq: 4 }], true)
    expect(named?.id).toBe('m1')
    expect(at(named, [], false)?.id, 'taken: its turn is on its way').toBe('m1')
    expect(at(named, [], true)).toBeNull()
  })

  it('leaves a host that does not draw it in its timeline to its host row, as before', () => {
    expect(projectSessionPendingInput(sent, [], [hostRow], [], false)).toBeNull()
  })
})
