import { describe, expect, it, vi } from 'vitest'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { loadPendingDeliveryHistory, projectSessionPendingDeliveries, settledHostRow } from '@/lib/pendingSessionDeliveries'
import { projectSessionPendingInput } from '@/lib/pendingSessionInput'
import { setLocalePreference } from '@/i18n'
import type { SessionInput } from '@/lib/sessionInput'
import { activeTurnWithInputs, projectPendingMessages, type PendingMessageProjectionCache } from '@session-chat/state/pending-prompt'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'

const envelope = (id: string, content = 'hello') => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender', messageId: `msg:${id}`, at: '2026-11-02 04:00 UTC-8', content })
const row = (id: string, seq: number, state: LifeView['pending']['items'][number]['state'] = 'queued') => ({ seq, messageId: id, text: envelope(id), preview: 'hello', kind: 'session-direct' as const, state, failure: null, sentAt: 10000 })
const view = (items: LifeView['pending']['items']): LifeView => ({ sessionId: 's', version: 1, kind: 'ready', stage: null, pending: { count: items.length, items }, hold: null, failure: null, lastExit: null, nativeSession: null })
const turn = (id: string, text: string): TranscriptTurn => ({ id, seq: 1, initiator: 'agent', startedAt: 5000, items: [{ kind: 'message', id: `${id}:native-user`, seq: 0, role: 'user', text }] })

describe('side-window sender and host custody overlap', () => {
  it.each(['queued', 'dispatching', 'accepted'] as const)('draws one ordinary input while its host receipt is %s', state => {
    const receipt = { ...row('same-client-id', 1, state), text: 'ordinary side-window input' }
    const sender: SessionInput = { id: receipt.messageId, text: receipt.text, accountId: 'owner', sessionId: 's',
      deviceId: null, createdAt: 10000, queued: false, baseline: [] }
    const life = view([receipt])
    // The host holds it: its row is the one owner, the sender's copy draws nothing.
    expect(projectSessionPendingInput(null, [sender], life.pending.items, [])).toBeNull()
    // Taken by the agent with no echo, it is a message of its own among the committed turns; otherwise it waits.
    const projected = projectPendingMessages([], null, projectSessionPendingDeliveries([], life, []))
    const tail = activeTurnWithInputs(projected.active, null, projected.waiting)
    const drawn = [...projected.committed, ...(tail ? [tail] : [])].flatMap(turn => turn.items)
      .filter(item => item.kind === 'message' && item.role === 'user')
    expect(drawn).toHaveLength(1)
    expect(drawn[0]).toMatchObject({ id: sender.id, text: sender.text })
  })

  it('keeps a distinct client input even when its text is identical', () => {
    const receipt = { ...row('same-client-id', 1), text: 'same words' }
    const sender: SessionInput = { id: receipt.messageId, text: receipt.text, accountId: 'owner', sessionId: 's',
      deviceId: null, createdAt: 10000, queued: false, baseline: [] }
    const life = view([receipt, { ...receipt, messageId: 'different-client-id', seq: 2 }])
    const own = projectSessionPendingInput(null, [sender], life.pending.items, [])
    const received = projectSessionPendingDeliveries([], life, [])
    expect(activeTurnWithInputs(null, own, projectPendingMessages([], null, received).waiting)?.items.map(item => item.id))
      .toEqual(['same-client-id', 'different-client-id'])
  })
})

describe('incoming delivery custody', () => {

  it('holds a failure older than the first held turn until its page is read', () => {
    const failed = { ...row('old', 1, 'failed'), kind: 'inbox-batch' as const, failure: 'refused', sentAt: 1000 }
    const held = [turn('held', 'question')]
    expect(projectSessionPendingDeliveries([], view([failed]), held, undefined, true)).toEqual([])
    expect(projectSessionPendingDeliveries([], view([failed]), held, undefined, false).map(input => input.id)).toEqual(['old'])
    expect(projectSessionPendingDeliveries([], view([{ ...failed, sentAt: 9000 }]), held, undefined, true).map(input => input.id)).toEqual(['old'])
  })

  it('orders host messages by queue sequence, preserves the envelope, and leaves messages waiting in the queue alone', () => {
    const a = row('a', 1), b = row('b', 2)
    const result = projectSessionPendingDeliveries([], view([b, { ...row('manual', 0), kind: 'ordinary', waits: true }, a]), [])
    expect(result.map(input => input.id)).toEqual(['a', 'b'])
    expect(result[0]).toMatchObject({ text: a.text, received: true, delivery: { state: 'receiving' } })
    expect(activeTurnWithInputs(null, null, result)?.items).toMatchObject([{ text: a.text }, { text: b.text }])
  })

  it('recognizes early native echoes despite slow host clocks, prefix renumbering, and identical message bodies', () => {
    const a = row('a', 1), b = row('b', 2)
    const native = turn('s:turn:6', a.text)
    const initial = projectSessionPendingDeliveries([], view([a, b]), [native])
    const projected = projectPendingMessages([], native, initial)
    expect(projected.waiting.map(input => input.id)).toEqual(['b'])
    expect(activeTurnWithInputs(projected.active, null, projected.waiting)?.items).toHaveLength(2)
    const stored = { ...native, id: 's:turn:s6', items: [{ ...native.items[0]!, id: 's:turn:s6:native-user' }] }
    const next = projectSessionPendingDeliveries(initial, view([{ ...a, state: 'accepted' }, b]), [stored])
    expect(projectPendingMessages([], stored, next).waiting.map(input => input.id)).toEqual(['b'])
  })

  it('clears an unknown marker on a real echo without duplicating or mutating history', () => {
    const a = { ...row('a', 1, 'unknown'), kind: 'inbox-batch' as const }
    const history = [turn('old-replay', a.text), turn('final-echo', a.text)]
    const inputs = projectSessionPendingDeliveries([], view([a]), history)
    const result = projectPendingMessages(history, null, inputs)
    expect(inputs[0]?.delivery).toMatchObject({ state: 'unknown', retryable: false })
    expect(projectSessionPendingDeliveries(inputs, null, history)[0]?.delivery).toMatchObject({ state: 'unknown', retryable: false })
    expect(result.waiting).toEqual([])
    expect(result.committed[0]).toBe(history[0])
    expect(result.committed[1]?.items[0]).not.toHaveProperty('sendStatus')
    expect(history[1]?.items[0]).not.toHaveProperty('sendStatus')
    expect(result.committed.flatMap(t => t.items)).toHaveLength(2)
    const accepted = projectSessionPendingDeliveries(inputs, view([{ ...a, state: 'accepted' }]), history)
    expect(projectPendingMessages(history, null, accepted).waiting).toEqual([])
  })

  it('retains unknown-before-history and startup failure without offering an unsafe unknown resend', () => {
    const unknown = projectSessionPendingDeliveries([], view([row('a', 1, 'unknown')]), [])
    // No message of it on the timeline yet (the host's timeline draws it as a turn of its own): the page still has it.
    expect(projectPendingMessages([], null, unknown)).toMatchObject({ waiting: [{ id: 'a' }], committed: [] })
    const own: TranscriptTurn = { id: 'pending:a:turn', seq: 1, initiator: 'agent', items: [{ kind: 'message', id: 'a', seq: 0, role: 'user', text: envelope('a'), _meta: { guguClientMessageId: 'a' } }] }
    expect(projectPendingMessages([own], null, unknown)).toMatchObject({ waiting: [], committed: [{ items: [{ sendStatus: { state: 'unknown' } }] }] })
    const received = turn('echo', envelope('a'))
    expect(projectPendingMessages([received], null, unknown).waiting).toHaveLength(0)
    const failed = projectSessionPendingDeliveries([], { ...view([row('b', 2)]), hold: 'start-failed', kind: 'failed' }, [])
    expect(failed[0]?.delivery).toMatchObject({ state: 'failed', retryable: true })
    const stillUnknown = projectSessionPendingDeliveries(unknown, { ...view([row('a', 1, 'unknown')]), hold: 'start-failed', kind: 'failed' }, [])
    expect(stillUnknown[0]?.delivery).toMatchObject({ state: 'unknown', retryable: false })
  })

  it('says in words why a withheld permission command was not sent', () => {
    const failed = { ...row('w', 1, 'failed'), text: '/yolo', failure: 'permission_command_withheld' }
    setLocalePreference('zh-CN')
    expect(projectSessionPendingDeliveries([], view([failed]), [])[0]?.delivery?.error)
      .toBe('这条命令会绕过咕咕的权限设置，没有发送。')
  })

  it('input held for the person\'s choice (the engine lost the session) waits, the person\'s own first message included', () => {
    const own = { ...row('first', 1), kind: 'ordinary' as const, text: 'my first words' }
    const held = { ...view([own, { ...row('b', 2), waits: true }, row('done', 3, 'accepted')]), hold: 'start-failed' as const, kind: 'failed' as const, awaitsPerson: true as const }
    const drawn = projectSessionPendingDeliveries([], held, [])
    expect(drawn.map(input => [input.id, input.delivery?.state])).toEqual([['first', 'awaiting-choice'], ['b', 'awaiting-choice'], ['done', 'accepted']])
    // Any other failed start is still a failure, and leaves the person's own message to its failed turn.
    const failed = projectSessionPendingDeliveries([], { ...held, awaitsPerson: undefined }, [])
    expect(failed.map(input => [input.id, input.delivery?.state])).toEqual([['first', 'failed'], ['done', 'accepted']])
  })

  it('offers resend and discard on a failed host row the host marks resendable and discardable', () => {
    const failed = { ...row('f', 1, 'failed'), failure: 'declined', resendable: true, discardable: true }
    const life = view([failed, { ...row('g', 2, 'failed'), failure: 'declined', resendable: false, discardable: false }, { ...row('q', 3), discardable: true }])
    const drawn = projectSessionPendingDeliveries([], life, [])
    expect(drawn.map(input => [input.id, input.delivery])).toMatchObject([['f', { state: 'failed', retryable: true }], ['g', { state: 'failed', retryable: false }], ['q', { state: 'receiving' }]])
    expect(['f', 'g', 'q', 'missing'].map(id => settledHostRow(life, id))).toEqual([true, false, false, false])
    // The host let go of them: the failed ones leave at once, the one it took stays until the timeline has its message.
    expect(projectSessionPendingDeliveries(drawn, view([]), []).map(input => [input.id, input.delivery])).toEqual([['q', { state: 'accepted' }]])
    expect(projectSessionPendingDeliveries(drawn, view([]), [turn('own', envelope('q'))])).toEqual([])
  })

  it('keeps a typed input the host refused on screen, resendable, drawn from its host row alone', () => {
    const failed = { ...row('typed', 1, 'failed'), text: 'typed words', failure: 'declined', resendable: true, discardable: true }
    const sender: SessionInput = { id: 'typed', text: 'typed words', accountId: 'owner', sessionId: 's', deviceId: null, createdAt: 10000, queued: false, baseline: [] }
    expect(projectSessionPendingInput(null, [sender], [failed], [])).toBeNull()
    const drawn = projectSessionPendingDeliveries([], view([failed]), [])
    expect(drawn.map(input => [input.id, input.delivery])).toMatchObject([['typed', { state: 'failed', retryable: true }]])
    // Sender custody ended: the host row still draws it, until it is discarded.
    expect(projectSessionPendingDeliveries(drawn, view([failed]), [])).toHaveLength(1)
    expect(projectSessionPendingDeliveries(drawn, view([]), [])).toEqual([])
  })

  it('reuses decorated committed turns while an unrelated active turn streams', () => {
    const item = row('a', 1, 'unknown'), history = [turn('old', item.text)]
    const inputs = projectSessionPendingDeliveries([], view([item]), history)
    const cache: PendingMessageProjectionCache = new WeakMap()
    const first = projectPendingMessages(history, null, inputs, cache)
    const second = projectPendingMessages(history, turn('current', 'Streaming'), inputs, cache)
    expect(second.committed[0]).toBe(first.committed[0])
  })
})


it('resolves unknown native echoes beyond a trimmed first page before publishing the initial transcript', async () => {
  const inputs = projectSessionPendingDeliveries([], view([row('a', 1, 'unknown'), row('b', 2, 'unknown')]), [])
  const newest = [turn('latest', 'Latest response')]
  let reads = 0
  const result = await loadPendingDeliveryHistory(newest, true, inputs, async () => {
    reads++
    return reads === 1 ? { turns: [turn('b-echo', envelope('b'))], hasOlder: true }
      : { turns: [turn('a-echo', envelope('a'))], hasOlder: true }
  }, () => true)
  expect(reads).toBe(2)
  expect(result.hasOlder).toBe(true)
  const projected = projectPendingMessages([...result.turns, ...newest], null, inputs)
  expect(projected.waiting).toEqual([])
  expect(projected.committed.map(t => t.id)).toEqual(['a-echo', 'b-echo', 'latest'])
})


it('keeps a genuinely unconfirmed input at the tail only after the history is exhausted', async () => {
  const inputs = projectSessionPendingDeliveries([], view([row('unconfirmed', 1, 'unknown')]), [])
  const result = await loadPendingDeliveryHistory([turn('latest', 'Other input')], true, inputs,
    async () => ({ turns: [turn('old', 'Old input')], hasOlder: false }), () => true)
  expect(result.hasOlder).toBe(false)
  expect(result.reason).toBe('end')
  const drawn = projectPendingMessages(result.turns, null, inputs)
  expect(drawn.waiting.map(input => input.id)).toEqual(['unconfirmed'])
})

it('adds no history request for ordinary sends or when unknown echoes are already in the first page', async () => {
  const read = async () => { throw new Error('Unexpected extra history request') }
  expect((await loadPendingDeliveryHistory([], true, [], read, () => true)).pages).toBe(0)
  const input = projectSessionPendingDeliveries([], view([row('a', 1, 'unknown')]), [])
  expect((await loadPendingDeliveryHistory([turn('native', envelope('a'))], true, input, read, () => true)).pages).toBe(0)
})

it('bounds the search and hands an out-of-budget receipt to its later native history exactly once', async () => {
  const inputs = projectSessionPendingDeliveries([], view([row('late', 1, 'unknown')]), [])
  let calls = 0
  const newest = [turn('latest', 'Latest question')]
  const bounded = await loadPendingDeliveryHistory(newest, true, inputs, async () => {
    calls++
    return { turns: [turn(`page-${calls}`, 'Unrelated question')], hasOlder: true }
  }, () => true)
  expect(calls).toBe(6)
  expect(bounded.reason).toBe('pages')
  expect(projectPendingMessages([...bounded.turns, ...newest], null, inputs).waiting).toHaveLength(1)
  const native = turn('late-native', envelope('late'))
  const landed = projectPendingMessages([native, ...bounded.turns, ...newest], null, inputs)
  expect(landed.waiting).toEqual([])
  expect(landed.committed.flatMap(t => t.items.filter(item => 'sendStatus' in item))).toHaveLength(0)
  const later = projectPendingMessages([turn('earlier-page', 'Earlier question'), ...landed.committed], null, inputs)
  expect(later.waiting).toEqual([])
  expect(later.committed.flatMap(t => t.items.filter(item => 'sendStatus' in item))).toEqual([])
})

it('does not merge a history page beyond the byte budget', async () => {
  const inputs = projectSessionPendingDeliveries([], view([row('a', 1, 'unknown')]), [])
  const result = await loadPendingDeliveryHistory([], true, inputs,
    async () => ({ turns: [turn('old', 'Unrelated')], hasOlder: true }), () => true, { pages: 6, bytes: 1, milliseconds: 1500 })
  expect(result.reason).toBe('bytes')
  expect(result.pages).toBe(1)
  expect(result.turns).toEqual([])
  expect(result.hasOlder).toBe(true)
})

it('ends the supplemental read at its UI deadline without waiting for a slow host', async () => {
  vi.useFakeTimers()
  try {
    const inputs = projectSessionPendingDeliveries([], view([row('a', 1, 'unknown')]), [])
    let calls = 0
    const pending = loadPendingDeliveryHistory([], true, inputs, () => { calls++; return new Promise(() => {}) }, () => true)
    await vi.advanceTimersByTimeAsync(1500)
    const result = await pending
    expect(result.reason).toBe('timeout')
    expect(result.milliseconds).toBe(1500)
    expect(result.turns).toEqual([])
    expect(calls).toBe(1)
  } finally { vi.useRealTimers() }
})


it('keeps already-sent human inputs in the transcript while their receiver retains them', () => {
  const human = { ...row('human', 1), text: 'human input', kind: 'session-direct' as const }
  expect(projectSessionPendingDeliveries([], view([human]), [])[0]).toMatchObject({ id: 'human', received: false, delivery: { state: 'receiving' } })
  expect(projectSessionPendingDeliveries([], view([{ ...human, state: 'accepted' }]), [])[0]).toMatchObject({ id: 'human', received: false, delivery: { state: 'accepted' } })
  expect(projectSessionPendingDeliveries([], view([{ ...human, state: 'unknown' }]), [])[0]).toMatchObject({ received: false, delivery: { state: 'unknown' } })
})

it('finds a plain unknown receipt using the complete anchor context, without sender-host clock comparisons', () => {
  const anchor = turn('anchor', 'Earlier input')
  const input = { ...row('unknown-human', 1, 'unknown'), text: 'Next input' }
  const waiting = projectSessionPendingDeliveries([], view([input]), [anchor])
  const native = turn('native-next', input.text)
  const found = projectSessionPendingDeliveries(waiting, view([input]), [anchor, native])
  const projection = projectPendingMessages([anchor, native], null, found)
  expect(projection.waiting).toEqual([])
  expect(projection.committed[1]?.items[0]).not.toHaveProperty('sendStatus')
  expect(projectSessionPendingDeliveries(found, view([]), [anchor, native])).toEqual([])
})

it('rechecks mutable active messages instead of caching an incomplete native envelope list', () => {
  const input = row('later', 1, 'unknown')
  const pending = projectSessionPendingDeliveries([], view([input]), [])
  const active = turn('active', envelope('earlier'))
  const cache: PendingMessageProjectionCache = new WeakMap()
  expect(projectPendingMessages([], active, pending, cache).waiting.map(input => input.id)).toEqual(['later'])
  active.items.push({ ...turn('later-native', input.text).items[0]!, seq: 1 })
  const projection = projectPendingMessages([], active, pending, cache)
  expect(projection.waiting).toEqual([])
  expect(projection.active?.items[1]).toMatchObject({ id: 'later-native:native-user', role: 'user' })
  expect(projection.active?.items[1]).not.toHaveProperty('sendStatus')
})


it('offers explicit recovery only when the host advertises it, and never resends during projection', () => {
  const receipt = { ...row('restart-input', 1, 'unknown'), resendable: true }
  const inputs = projectSessionPendingDeliveries([], view([receipt]), [])
  expect(inputs[0]?.delivery).toEqual({ state: 'unknown', retryable: true, error: undefined })
  const native = { ...turn('recovered', 'different display text'), outcome: { kind: 'error' as const, reason: 'prompt_failed' as const },
    items: [{ ...turn('recovered', 'different display text').items[0]!, _meta: { guguClientMessageId: receipt.messageId } }] }
  const result = projectPendingMessages([native], null, inputs)
  expect(result.waiting).toEqual([])
  expect(result.committed[0]?.items[0]).not.toHaveProperty('sendStatus')
})


it('removes a host-reconciled unknown even when its native echo is beyond the UI window', () => {
  const inputs = projectSessionPendingDeliveries([], view([{ ...row('older-than-budget', 1, 'unknown'), resendable: true }]), [])
  expect(projectSessionPendingDeliveries(inputs, view([]), [turn('latest', 'Unrelated')])).toEqual([])
})
