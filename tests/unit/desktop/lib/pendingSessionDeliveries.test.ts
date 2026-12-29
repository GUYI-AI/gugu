import { describe, expect, it } from 'vitest'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { DELIVERY_META } from '@gugu/session-core/session-record/contract'
import { hostRowPrompts, settledHostRow } from '@/lib/pendingSessionDeliveries'
import { projectSessionPendingInput } from '@/lib/pendingSessionInput'
import { setLocalePreference } from '@/i18n'
import type { SessionInput } from '@/lib/sessionInput'
import { activeTurnWithInputs, withHeldDeliveries, withPageRows, type HeldDeliveryCache } from '@session-chat/state/pending-prompt'
import { lifeInserts, type LifeView } from '@/session/shared/core/sessions/session-life'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'

const envelope = (id: string, content = 'hello') => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender', messageId: `msg:${id}`, at: '2026-11-02 04:00 UTC-8', content })
const row = (id: string, seq: number, state: LifeView['pending']['items'][number]['state'] = 'queued') => ({ seq, messageId: id, text: envelope(id), preview: 'hello', kind: 'session-direct' as const, state, failure: null, sentAt: 10000 })
const view = (items: LifeView['pending']['items']): LifeView => ({ sessionId: 's', version: 1, kind: 'ready', stage: null, pending: { count: items.length, items }, hold: null, failure: null, lastExit: null, nativeSession: null })
const turn = (id: string, text: string): TranscriptTurn => ({ id, seq: 1, initiator: 'agent', startedAt: 5000, items: [{ kind: 'message', id: `${id}:native-user`, seq: 0, role: 'user', text }] })

describe('side-window sender and host custody overlap', () => {
  it.each(['queued', 'dispatching'] as const)('draws one ordinary input while its host receipt is %s', state => {
    const receipt = { ...row('same-client-id', 1, state), text: 'ordinary side-window input' }
    const sender: SessionInput = { id: receipt.messageId, text: receipt.text, accountId: 'owner', sessionId: 's',
      deviceId: null, createdAt: 10000, queued: false }
    const life = view([receipt])
    // The host holds it: its row is the one owner, the sender's copy draws nothing.
    expect(projectSessionPendingInput(null, [sender], life.pending.items, [], false)).toBeNull()
    const tail = activeTurnWithInputs(null, null, hostRowPrompts(life, []))
    const drawn = (tail?.items ?? []).filter(item => item.kind === 'message' && item.role === 'user')
    expect(drawn).toHaveLength(1)
    expect(drawn[0]).toMatchObject({ id: sender.id, text: sender.text })
  })

  it('keeps a distinct client input even when its text is identical', () => {
    const receipt = { ...row('same-client-id', 1), text: 'same words' }
    const sender: SessionInput = { id: receipt.messageId, text: receipt.text, accountId: 'owner', sessionId: 's',
      deviceId: null, createdAt: 10000, queued: false }
    const life = view([receipt, { ...receipt, messageId: 'different-client-id', seq: 2 }])
    const own = projectSessionPendingInput(null, [sender], life.pending.items, [], false)
    expect(activeTurnWithInputs(null, own, hostRowPrompts(life, []))?.items.map(item => item.id))
      .toEqual(['same-client-id', 'different-client-id'])
  })
})

describe('a host row the page draws itself (a host that does not draw it in its timeline)', () => {
  it('holds a failure older than the first held turn until its page is read', () => {
    const failed = { ...row('old', 1, 'failed'), kind: 'inbox-batch' as const, failure: 'refused', sentAt: 1000 }
    const held = [turn('held', 'question')]
    expect(hostRowPrompts(view([failed]), held, undefined, true)).toEqual([])
    expect(hostRowPrompts(view([failed]), held, undefined, false).map(input => input.id)).toEqual(['old'])
    expect(hostRowPrompts(view([{ ...failed, sentAt: 9000 }]), held, undefined, true).map(input => input.id)).toEqual(['old'])
  })

  it('draws a row still on its way at the tail even when older pages are unread: only a settled receipt waits for its page', () => {
    const onItsWay = { ...row('sending', 1, 'dispatching'), sentAt: 1000 }
    const held = [turn('held', 'question')]
    expect(hostRowPrompts(view([onItsWay]), held, undefined, true).map(input => input.id)).toEqual(['sending'])
    expect(hostRowPrompts(view([{ ...onItsWay, state: 'unknown' }]), held, undefined, true)).toEqual([])
  })

  it('orders host messages by queue sequence, preserves the envelope, and leaves messages waiting in the queue alone', () => {
    const a = row('a', 1), b = row('b', 2)
    const result = hostRowPrompts(view([b, { ...row('manual', 0), kind: 'ordinary', waits: true }, a]), [])
    expect(result.map(input => input.id)).toEqual(['a', 'b'])
    expect(result[0]).toMatchObject({ text: a.text, received: true, delivery: { state: 'receiving' } })
    expect(activeTurnWithInputs(null, null, result)?.items).toMatchObject([{ text: a.text }, { text: b.text }])
  })

  it('draws a row taken by the agent nowhere: its record has it, or will; nothing waits for it to', () => {
    // The 12-18 sample: «hi» taken by a 0.3.27 host whose turn a 0.3.26 host's timeline does not hold. The page drew it
    // last, its turn running, for as long as it was open.
    const taken = { ...row('hi', 1, 'accepted'), kind: 'ordinary' as const, text: 'hi' }
    expect(hostRowPrompts(view([taken]), [])).toEqual([])
    expect(activeTurnWithInputs(null, null, hostRowPrompts(view([taken]), []))).toBeNull()
  })

  it('draws an unknown or failed row while the host holds it, as unknown, and not once its message is on the timeline', () => {
    const unknown = hostRowPrompts(view([row('a', 1, 'unknown')]), [])
    expect(unknown[0]?.delivery).toMatchObject({ state: 'unknown', retryable: false })
    expect(activeTurnWithInputs(null, null, unknown)?.items.map(item => item.id)).toEqual(['a'])
    const own: TranscriptTurn = { id: 'echo', seq: 1, initiator: 'agent', items: [{ kind: 'message', id: 'a', seq: 0, role: 'user', text: envelope('a') }] }
    expect(activeTurnWithInputs(null, null, withPageRows({ committed: [own], active: null }, unknown).waiting, [own])).toBeNull()
    // A failed start is the session's failure, said once by the session: what it holds waits for the retry there, not on its way.
    const held = hostRowPrompts({ ...view([row('b', 2)]), hold: 'start-failed', kind: 'failed' }, [])
    expect(held[0]?.delivery).toEqual({ state: 'awaiting-choice' })
    const stillUnknown = hostRowPrompts({ ...view([row('a', 1, 'unknown')]), hold: 'start-failed', kind: 'failed' }, [])
    expect(stillUnknown[0]?.delivery).toMatchObject({ state: 'unknown', retryable: false })
  })

  it('draws none of several rows again when one message of the timeline carries them all', () => {
    const rows = hostRowPrompts(view([row('a', 1, 'dispatching'), row('b', 2, 'dispatching'), row('c', 3, 'dispatching')]), [])
    const together = turn('batch', ['a', 'b', 'c'].map(id => envelope(id)).join('\n'))
    expect(rows).toHaveLength(3)
    expect(withPageRows({ committed: [together], active: null }, rows).waiting).toEqual([])
  })

  it('gives both views the same delivery state for mixed inputs on a failed start', () => {
    const life = { ...view([row('a', 1), row('b', 2, 'dispatching'),
      { ...row('c', 3, 'failed'), failure: 'rejected' }, row('d', 4, 'unknown')]), hold: 'start-failed' as const }
    const host = lifeInserts(life).map(item => item.delivery?.state)
    expect(host).toEqual(['awaiting-choice', 'awaiting-choice', 'failed', 'unknown'])
    expect(hostRowPrompts(life, []).map(item => item.delivery?.state)).toEqual(host)
  })

  it('says in words why a withheld permission command was not sent', () => {
    const failed = { ...row('w', 1, 'failed'), text: '/yolo', failure: 'permission_command_withheld' }
    setLocalePreference('zh-CN')
    expect(hostRowPrompts(view([failed]), [])[0]?.delivery?.error).toBe('这条命令会绕过咕咕的权限设置，没有发送。')
  })

  it('input held for the person\'s choice (the engine lost the session) waits, the person\'s own first message included', () => {
    const own = { ...row('first', 1), kind: 'ordinary' as const, text: 'my first words' }
    const held = { ...view([own, { ...row('b', 2), waits: true }, row('done', 3, 'accepted')]), hold: 'start-failed' as const, kind: 'failed' as const, awaitsPerson: true as const }
    expect(hostRowPrompts(held, []).map(input => [input.id, input.delivery?.state])).toEqual([['first', 'awaiting-choice'], ['b', 'awaiting-choice']])
    // Any other failed start is said once, by the session: every queued row waits for its retry, the waiting one too.
    expect(hostRowPrompts({ ...held, awaitsPerson: undefined }, []).map(input => [input.id, input.delivery?.state]))
      .toEqual([['first', 'awaiting-choice'], ['b', 'awaiting-choice']])
  })

  it('offers resend and discard on a failed host row the host marks resendable and discardable; a row let go is drawn no more', () => {
    const failed = { ...row('f', 1, 'failed'), failure: 'declined', resendable: true, discardable: true }
    const life = view([failed, { ...row('g', 2, 'failed'), failure: 'declined', resendable: false, discardable: false }, { ...row('q', 3), discardable: true }])
    expect(hostRowPrompts(life, []).map(input => [input.id, input.delivery])).toMatchObject([['f', { state: 'failed', retryable: true }], ['g', { state: 'failed', retryable: false }], ['q', { state: 'receiving' }]])
    expect(['f', 'g', 'q', 'missing'].map(id => settledHostRow(life, id))).toEqual([true, false, false, false])
    expect(hostRowPrompts(view([]), [])).toEqual([])
  })

  it('keeps a typed input the host refused on screen, resendable, drawn from its host row alone', () => {
    const failed = { ...row('typed', 1, 'failed'), text: 'typed words', failure: 'declined', resendable: true, discardable: true }
    const sender: SessionInput = { id: 'typed', text: 'typed words', accountId: 'owner', sessionId: 's', deviceId: null, createdAt: 10000, queued: false }
    expect(projectSessionPendingInput(null, [sender], [failed], [], false)).toBeNull()
    expect(hostRowPrompts(view([failed]), []).map(input => [input.id, input.delivery])).toMatchObject([['typed', { state: 'failed', retryable: true }]])
  })

  it('keeps already-sent human inputs in the transcript while their receiver retains them', () => {
    const human = { ...row('human', 1), text: 'human input', kind: 'session-direct' as const }
    expect(hostRowPrompts(view([human]), [])[0]).toMatchObject({ id: 'human', received: false, delivery: { state: 'receiving' } })
    expect(hostRowPrompts(view([{ ...human, state: 'unknown' }]), [])[0]).toMatchObject({ received: false, delivery: { state: 'unknown' } })
  })

  it('offers explicit recovery only when the host advertises it', () => {
    const receipt = { ...row('restart-input', 1, 'unknown'), resendable: true }
    expect(hostRowPrompts(view([receipt]), [])[0]?.delivery).toEqual({ state: 'unknown', retryable: true, error: undefined })
  })
})

describe('a message the host draws in its timeline itself (#5882)', () => {
  const held = (id: string, delivery: unknown): TranscriptTurn => ({ id: `pending:${id}:turn`, seq: 1, initiator: 'user',
    items: [{ kind: 'message', id, seq: 0, role: 'user', text: 'words', _meta: { [DELIVERY_META]: delivery } }] })

  it('draws where its delivery stands from the host\'s word on its item, the failure as the person reads it', () => {
    const turns = [held('f', { state: 'failed', resendable: true, failure: 'raw' }), held('r', { state: 'receiving' }), held('u', { state: 'unknown', resendable: false, failure: null })]
    const { committed } = withHeldDeliveries(turns, null, failure => `said: ${failure}`)
    expect(committed.map(turn => (turn.items[0] as { sendStatus?: unknown }).sendStatus)).toEqual([
      { state: 'failed', retryable: true, error: 'said: raw' }, { state: 'receiving' }, { state: 'unknown', retryable: false }])
  })

  it('says unknown only of a message standing on its own: in an agent\'s turn it was delivered', () => {
    const inTurn: TranscriptTurn = { ...held('u', { state: 'unknown', resendable: false, failure: null }), id: 'agent-turn' }
    expect(withHeldDeliveries([inTurn], null).committed[0]).toBe(inTurn)
  })

  it('reuses committed turns while an unrelated active turn streams', () => {
    const history = [held('f', { state: 'failed', resendable: false, failure: 'x' })]
    const cache: HeldDeliveryCache = new WeakMap()
    const first = withHeldDeliveries(history, null, undefined, cache)
    const second = withHeldDeliveries(history, turn('current', 'Streaming'), undefined, cache)
    expect(second.committed[0]).toBe(first.committed[0])
  })
})
