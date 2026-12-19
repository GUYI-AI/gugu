import { describe, expect, it } from 'vitest'
import type { HostPendingRow, SessionInput } from '../sessionInput'
import { activeTurnWithInputs, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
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

// On a host that draws the messages it holds in its timeline, its life row names an input before the timeline shows it:
// they come by two channels. The sender's copy holds the input's place until the timeline shows it, so the input is one
// row all along (none in between: the transcript scrolled back and forth by its height on every send).
describe('an input handed from its sender\'s copy to a host that draws it in the timeline', () => {
  const sent: PendingPrompt = { id: 'm1', text: 'hello', sentAt: 1, held: true, delivery: { state: 'sending' } }
  const hostRow = { messageId: 'm1' } as HostPendingRow
  const echo: TranscriptTurn = { id: 'insert:m1', seq: 3, initiator: 'user', items: [
    { kind: 'message', id: 'm1', seq: 0, role: 'user', text: 'hello', _meta: { guguClientMessageId: 'm1' } }] } as TranscriptTurn
  const rows = (committed: TranscriptTurn[], copy: PendingPrompt | null) => [...committed, activeTurnWithInputs(null, copy, [], committed)]
    .flatMap(turn => turn?.items ?? []).filter(item => item.kind === 'message' && item.role === 'user' && item.id === 'm1').length

  it('keeps the copy once its host row names it, until the timeline shows it, one row at each step', () => {
    // Acknowledged: the sender row is gone, the host row not here yet.
    const acked = projectSessionPendingInput(sent, [], [], [], true)
    expect(acked).toMatchObject({ id: 'm1', delivery: { state: 'receiving' } })
    expect(rows([], acked)).toBe(1)
    // The host row names it; the timeline has not shown it.
    const named = projectSessionPendingInput(acked, [], [hostRow], [], true)
    expect(named).toMatchObject({ id: 'm1', delivery: { state: 'receiving' } })
    expect(rows([], named)).toBe(1)
    // The timeline shows it: within the read that brings it the copy still stands, drawn once, then goes.
    expect(rows([echo], named)).toBe(1)
    const gone = projectSessionPendingInput(named, [], [hostRow], [echo], true)
    expect(gone).toBeNull()
    expect(rows([echo], gone)).toBe(1)
  })

  it('keeps the copy, once, while the timeline does not come', () => {
    let copy: PendingPrompt | null = sent
    for (const host of [[], [hostRow], [hostRow], [], []]) {
      copy = projectSessionPendingInput(copy, [], host, [], true)
      expect(copy?.id).toBe('m1')
      expect(rows([], copy)).toBe(1)
    }
  })

  it('leaves a host that does not draw it in its timeline to its host row, as before', () => {
    expect(projectSessionPendingInput(sent, [], [hostRow], [], false)).toBeNull()
  })
})
