import { describe, expect, it, vi } from 'vitest'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { loadPendingDeliveryHistory, projectSessionPendingDeliveries, settledHostRow } from '@/lib/pendingSessionDeliveries'
import { projectSessionPendingInput } from '@/lib/pendingSessionInput'
import type { SessionInput } from '@/lib/sessionInput'
import { activeTurnWithInputs, projectPendingMessages, type PendingMessageProjectionCache, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { planConversationSegments } from '@session-chat/state/conversation-segments'
import { conversationOutput } from '@session-chat/state/conversation-process'

const envelope = (id: string, content = 'hello') => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender', messageId: `msg:${id}`, at: '2026-11-02 04:00 UTC-8', content })
const row = (id: string, seq: number, state: LifeView['pending']['items'][number]['state'] = 'queued') => ({ seq, messageId: id, text: envelope(id), preview: 'hello', kind: 'session-direct' as const, state, failure: null, sentAt: 10000 })
const view = (items: LifeView['pending']['items']): LifeView => ({ sessionId: 's', version: 1, kind: 'ready', stage: null, pending: { count: items.length, items }, hold: null, failure: null, lastExit: null, nativeSession: null })
const turn = (id: string, text: string): TranscriptTurn => ({ id, seq: 1, initiator: 'agent', startedAt: 5000, items: [{ kind: 'message', id: `${id}:native-user`, seq: 0, role: 'user', text }] })
const work = (id: string, at: number): Extract<TranscriptTurn['items'][number], { kind: 'execute-tool-call' }> => ({ kind: 'execute-tool-call', id, seq: at,
  toolCallId: id, title: id, status: 'done', at })
const segments = (record: TranscriptTurn) => planConversationSegments(record, true).filter(block => block.kind === 'segment')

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
  it('freezes the process before a mid-turn delivery while later tools belong below it', () => {
    const first: TranscriptTurn = { ...turn('running', 'initial question'), startedAt: 1000, items: [
      ...turn('running', 'initial question').items,
      ...Array.from({ length: 5 }, (_, i) => work(`before-${i}`, 2000 + i * 100)),
      { kind: 'message', id: 'reply-before', seq: 3000, role: 'assistant', text: 'first reply', at: 3000 },
    ] }
    const delivery = { ...row('inserted', 1), sentAt: 4000 }
    const inputs = projectSessionPendingDeliveries([], view([delivery]), [first])
    const initial = activeTurnWithInputs(first, null, inputs)!
    const later: TranscriptTurn = { ...first, items: [...first.items,
      ...Array.from({ length: 3 }, (_, i) => work(`after-${i}`, 5000 + i * 100)),
    ] }
    const nextInputs = projectSessionPendingDeliveries(inputs, view([delivery]), [later])
    const shown = activeTurnWithInputs(later, null, nextInputs)!
    const before = segments(initial)[0]!
    const [frozen, live] = segments(shown)
    expect(frozen).toEqual(before)
    expect(conversationOutput(frozen!.items).steps).toHaveLength(5)
    expect(conversationOutput(live!.items).steps).toHaveLength(3)
    expect(live).toMatchObject({ id: 'running:process@inserted', live: true, startedAt: 4000 })
    expect(shown.items.map(item => item.id)).toEqual([...first.items.map(item => item.id), 'inserted', 'after-0', 'after-1', 'after-2'])
    expect(later.items.some(item => item.id === 'inserted')).toBe(false)
    const committed = { ...later, endedAt: 9000, outcome: { kind: 'done' as const } }
    const settled = projectPendingMessages([committed], null, nextInputs)
    expect(settled.waiting).toEqual([])
    const closed = planConversationSegments(settled.committed[0]!, false).filter(block => block.kind === 'segment')
    expect(closed.map(segment => conversationOutput(segment.items).steps.length)).toEqual([5, 3])
    expect(closed[0]).toMatchObject({ endedAt: 4000, live: false })
  })

  it('never puts a delivery the host settled as failed into a turn, running or committed', () => {
    // Opened days later while a turn runs: the old failed row is seen first at that turn's tail.
    const running: TranscriptTurn = { ...turn('running', 'question'), startedAt: 900_000, items: [work('before', 901_000)] }
    const failed = { ...row('failed', 1, 'failed'), kind: 'inbox-batch' as const, failure: 'refused', sentAt: 1000 }
    const inputs = projectSessionPendingDeliveries([], view([failed]), [running])
    expect(inputs[0]).toMatchObject({ delivery: { state: 'failed' }, position: { turnId: 'running', withinTurn: true } })
    const committed = { ...running, items: [...running.items, work('after', 902_000)], endedAt: 903_000, outcome: { kind: 'done' as const } }
    const settled = projectPendingMessages([committed], null, inputs)
    // Its own closed turn at its send time, before the turn that ran after it, and nothing left for the live tier.
    expect(settled.committed.map(turn => turn.id)).toEqual(['pending:failed:turn', 'running'])
    expect(settled.committed[1]!.items.map(item => item.id)).toEqual(['before', 'after'])
    expect(settled.waiting).toEqual([])
    // Sent after every committed turn: it closes the committed tier, still outside the running turn.
    const late = projectPendingMessages([committed], running, [{ ...inputs[0]!, sentAt: 950_000 }])
    expect(late.committed.map(turn => turn.id)).toEqual(['running', 'pending:failed:turn'])
    expect(late.active).toBe(running)
  })

  it('holds a failure older than the first held turn until its page is read', () => {
    const failed = { ...row('old', 1, 'failed'), kind: 'inbox-batch' as const, failure: 'refused', sentAt: 1000 }
    const held = [turn('held', 'question')]
    expect(projectSessionPendingDeliveries([], view([failed]), held, undefined, true)).toEqual([])
    expect(projectSessionPendingDeliveries([], view([failed]), held, undefined, false).map(input => input.id)).toEqual(['old'])
    expect(projectSessionPendingDeliveries([], view([{ ...failed, sentAt: 9000 }]), held, undefined, true).map(input => input.id)).toEqual(['old'])
  })

  it('keeps simultaneous deliveries in queue order at the same captured boundary', () => {
    const initial: TranscriptTurn = { ...turn('running', 'question'), startedAt: 1000, items: [work('before', 2000)] }
    const a = { ...row('a', 1), sentAt: 4000 }, b = { ...row('b', 2), sentAt: 4500 }
    const inputs = projectSessionPendingDeliveries([], view([b, a]), [initial])
    const later = { ...initial, items: [...initial.items, work('after', 5000)] }
    const refreshed = projectSessionPendingDeliveries(inputs, view([a, b]), [later])
    const shown = activeTurnWithInputs(later, null, refreshed)!
    expect(shown.items.map(item => item.id)).toEqual(['before', 'a', 'b', 'after'])
    expect(segments(shown).map(segment => conversationOutput(segment.items).steps.length)).toEqual([1, 1])
    expect(segments(shown).at(-1)).toMatchObject({ startedAt: 4500, live: true })
  })

  it('does not advance the closed process clock when an earlier tool completes late', () => {
    const initial: TranscriptTurn = { ...turn('running', 'question'), startedAt: 1000,
      items: [{ ...work('before', 2000), status: 'running' }] }
    const delivery = { ...row('inserted', 1), sentAt: 4000 }
    const inputs = projectSessionPendingDeliveries([], view([delivery]), [initial])
    const original = segments(activeTurnWithInputs(initial, null, inputs)!)[0]!
    const later = { ...initial, items: [{ ...work('before', 2000), completedAt: 7000 }, work('after', 8000)] }
    const shown = activeTurnWithInputs(later, null, projectSessionPendingDeliveries(inputs, view([delivery]), [later]))!
    expect(segments(shown)[0]).toMatchObject({ startedAt: original.startedAt, endedAt: original.endedAt, live: false })
    expect(original.endedAt).toBe(4000)
    expect(segments(shown).map(segment => conversationOutput(segment.items).steps.length)).toEqual([1, 1])
  })

  it('splits a growing tool group at its captured child without losing native identities', () => {
    const group = { kind: 'tool-group' as const, id: 'group', seq: 1, label: 'work', groupKind: 'read-batch' as const,
      status: 'running' as const, children: [work('before', 2000)] }
    const initial: TranscriptTurn = { ...turn('running', 'question'), startedAt: 1000, items: [group] }
    const delivery = { ...row('inserted', 1), sentAt: 4000 }
    const inputs = projectSessionPendingDeliveries([], view([delivery]), [initial])
    const later = { ...initial, items: [{ ...group, children: [...group.children, work('after', 5000)] }] }
    const shown = activeTurnWithInputs(later, null, projectSessionPendingDeliveries(inputs, view([delivery]), [later]))!
    expect(segments(shown).map(segment => conversationOutput(segment.items).steps.map(item => item.id))).toEqual([['before'], ['after']])
    expect(shown.items.map(item => item.id)).toEqual(['group', 'inserted', 'group@inserted'])
    expect(later.items[0]!.children.map(item => item.id)).toEqual(['before', 'after'])
  })

  it('orders host messages by queue sequence, preserves the envelope, and leaves messages waiting in the queue alone', () => {
    const a = row('a', 1), b = row('b', 2)
    const result = projectSessionPendingDeliveries([], view([b, { ...row('manual', 0), kind: 'ordinary', waits: true }, a]), [])
    expect(result.map(input => input.id)).toEqual(['a', 'b'])
    expect(result[0]).toMatchObject({ text: a.text, received: true, delivery: { state: 'receiving' } })
    expect(activeTurnWithInputs(null, null, result)?.items).toMatchObject([{ text: a.text }, { text: b.text }])
  })

  it('holds accepted-before-echo through a history prepend and replaces only the matching receipt', () => {
    const initial = projectSessionPendingDeliveries([], view([row('a', 1), row('b', 2)]), [])
    const accepted = projectSessionPendingDeliveries(initial, view([]), [turn('older', envelope('unrelated'))])
    expect(accepted.map(input => input.delivery?.state)).toEqual(['accepted', 'accepted'])
    const history = [turn('old', 'old input'), turn('first', envelope('a'))]
    expect(projectSessionPendingDeliveries(accepted, view([]), history).map(input => input.id)).toEqual(['b'])
    expect(projectSessionPendingDeliveries(accepted, view([]), [...history, turn('second', envelope('b'))])).toEqual([])
  })

  it('recognizes early native echoes despite slow host clocks, prefix renumbering, and identical message bodies', () => {
    const a = row('a', 1), b = row('b', 2)
    const native = turn('s:turn:6', a.text)
    const initial = projectSessionPendingDeliveries([], view([a, b]), [native])
    const projected = projectPendingMessages([], native, initial)
    expect(projected.waiting.map(input => input.id)).toEqual(['b'])
    expect(activeTurnWithInputs(projected.active, null, projected.waiting)?.items).toHaveLength(2)
    const stored = { ...native, id: 's:turn:s6', items: [{ ...native.items[0]!, id: 's:turn:s6:native-user' }] }
    expect(projectSessionPendingDeliveries(initial, view([{ ...a, state: 'accepted' }, b]), [stored]).map(input => input.id)).toEqual(['b'])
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
    const narrowed = projectSessionPendingDeliveries(inputs, view([a]), [])
    expect(narrowed[0]?.nativeEcho).toEqual({ turnId: history[1]!.id, itemId: history[1]!.items[0]!.id })
    expect(projectPendingMessages([], null, narrowed).waiting).toEqual([])
    expect(result.committed.flatMap(t => t.items)).toHaveLength(2)
    const accepted = projectSessionPendingDeliveries(inputs, view([{ ...a, state: 'accepted' }]), history)
    expect(accepted).toEqual([])
    expect(projectPendingMessages(history, null, accepted).committed).toBe(history)
  })

  it('retains unknown-before-history and startup failure without offering an unsafe unknown resend', () => {
    const unknown = projectSessionPendingDeliveries([], view([row('a', 1, 'unknown')]), [])
    expect(projectPendingMessages([], null, unknown)).toMatchObject({ waiting: [], committed: [{ id: 'pending:a:turn' }] })
    const received = turn('echo', envelope('a'))
    expect(projectPendingMessages([received], null, unknown).waiting).toHaveLength(0)
    const failed = projectSessionPendingDeliveries([], { ...view([row('b', 2)]), hold: 'start-failed', kind: 'failed' }, [])
    expect(failed[0]?.delivery).toMatchObject({ state: 'failed', retryable: true })
    const stillUnknown = projectSessionPendingDeliveries(unknown, { ...view([row('a', 1, 'unknown')]), hold: 'start-failed', kind: 'failed' }, [])
    expect(stillUnknown[0]?.delivery).toMatchObject({ state: 'unknown', retryable: false })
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
    // Discarded: the row leaves the host and the bubble goes with it, instead of turning into "receiving".
    expect(projectSessionPendingDeliveries(drawn, view([]), []).map(input => input.id)).toEqual(['q'])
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
  expect(drawn.waiting).toEqual([])
  expect(drawn.committed.at(-1)?.id).toBe('pending:unconfirmed:turn')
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
  expect(projectPendingMessages([...bounded.turns, ...newest], null, inputs).committed.filter(t => t.id.startsWith('pending:'))).toHaveLength(1)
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
  expect(found[0]?.nativeEcho).toEqual({ turnId: native.id, itemId: native.items[0]!.id })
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
  expect(projectPendingMessages([], active, pending, cache).committed.map(t => t.id)).toEqual(['pending:later:turn'])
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
  const remembered = projectSessionPendingDeliveries(inputs, view([receipt]), [native])
  expect(projectPendingMessages([], null, remembered).waiting).toEqual([])
})


it('removes a host-reconciled unknown even when its native echo is beyond the UI window', () => {
  const inputs = projectSessionPendingDeliveries([], view([{ ...row('older-than-budget', 1, 'unknown'), resendable: true }]), [])
  expect(projectSessionPendingDeliveries(inputs, view([]), [turn('latest', 'Unrelated')])).toEqual([])
})

const deliveredId = '11111111-2222-4333-8444-555555555555'
const deliveredText = renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender', messageId: `msg:${deliveredId}`, at: '',
  chat: 'chat', chatKind: 'group', content: 'note' })
const queuedRow: LifeView['pending']['items'][number] = { seq: 1, messageId: deliveredId, preview: 'note', text: deliveredText, kind: 'inbox-batch',
  state: 'queued', failure: null, sentAt: 150 }
const life = (rows: LifeView['pending']['items'], exited = false): LifeView => ({ sessionId: 's', version: 1,
  kind: exited ? 'dormant' : 'ready', stage: null, pending: { count: rows.length, items: rows }, hold: null, failure: null,
  lastExit: exited ? 'exited' : null, processExited: exited, nativeSession: null })
const running: TranscriptTurn = { id: 'a', seq: 1, initiator: 'user', startedAt: 100, items: [] }
const ended: TranscriptTurn = { ...running, outcome: { kind: 'done', reason: 'end_turn' } } as TranscriptTurn
const echo: TranscriptTurn = { ...ended, items: [{ kind: 'message', id: 'native', seq: 0, role: 'user', text: deliveredText }] } as TranscriptTurn

/**
 * Each step is one host view and transcript, as a surface sees them; the projection is fed back as the surface does.
 * Pending, as drawn: a row waiting to be received, or one in the waiting block below everything else.
 */
function projectDelivered(steps: Array<{ view: LifeView; committed: TranscriptTurn[]; active?: TranscriptTurn }>) {
  let previous: PendingPrompt[] = []
  return steps.map(({ view, committed, active = null }) => {
    previous = projectSessionPendingDeliveries(previous, view, [...committed, ...(active ? [active] : [])])
    const drawn = projectPendingMessages(committed, active, previous)
    const tail = activeTurnWithInputs(drawn.active, null, drawn.waiting, drawn.committed)
    const turns = [...drawn.committed, ...(tail ? [tail] : [])]
    const status = (item: object) => 'sendStatus' in item ? (item.sendStatus as { state?: string } | undefined)?.state : undefined
    const rows = turns.flatMap(turn => turn.items.flatMap(item => item.kind === 'message' && item.text === deliveredText
      ? [{ block: turn.id.startsWith('pending:') && turn === tail, receiving: status(item) === 'receiving' }] : []))
    return { pending: rows.some(row => row.block || row.receiving), shown: rows.length }
  })
}

describe('pending = not yet delivered to the agent; delivered → it leaves', () => {
  it('injected mid-turn: pending while queued, out of pending once delivered, shown once', () => {
    expect(projectDelivered([
      { view: life([queuedRow]), committed: [], active: running },
      { view: life([]), committed: [], active: running },
    ])).toEqual([{ pending: true, shown: 1 }, { pending: false, shown: 1 }])
  })

  it('delivered at idle: out of pending at once, shown once', () => {
    expect(projectDelivered([
      { view: life([queuedRow]), committed: [ended] },
      { view: life([]), committed: [ended] },
    ])).toEqual([{ pending: true, shown: 1 }, { pending: false, shown: 1 }])
  })

  it('delivered before the engine exited: out of pending, shown once', () => {
    expect(projectDelivered([
      { view: life([queuedRow]), committed: [], active: running },
      { view: life([], true), committed: [running] },
    ])).toEqual([{ pending: true, shown: 1 }, { pending: false, shown: 1 }])
  })

  it('its native echo replaces it: still shown once', () => {
    expect(projectDelivered([
      { view: life([queuedRow]), committed: [ended] },
      { view: life([]), committed: [ended] },
      { view: life([]), committed: [echo] },
    ]).at(-1)).toEqual({ pending: false, shown: 1 })
  })

  it('stays pending while the host still holds it', () => {
    expect(projectDelivered([
      { view: life([queuedRow]), committed: [], active: running },
      { view: life([queuedRow]), committed: [ended] },
    ]).at(-1)).toEqual({ pending: true, shown: 1 })
  })
})

describe('a typed message has one owner: the host row, echo or not', () => {
  const typed = (state: LifeView['pending']['items'][number]['state'], waits: boolean): LifeView['pending']['items'][number] => ({ seq: 1,
    messageId: 'typed-client-id', preview: 'typed words', text: 'typed words', kind: 'session-direct', state, failure: null, sentAt: 150, ...(waits ? { waits: true as const } : {}) })
  function project(steps: Array<{ view: LifeView; committed: TranscriptTurn[]; active?: TranscriptTurn }>) {
    let previous: PendingPrompt[] = []
    return steps.map(({ view, committed, active = null }) => {
      const turns = [...committed, ...(active ? [active] : [])]
      previous = projectSessionPendingDeliveries(previous, view, turns)
      const own = projectSessionPendingInput(null, [], view.pending.items, turns)
      const drawn = projectPendingMessages(committed, active, previous)
      const tail = activeTurnWithInputs(drawn.active, own, drawn.waiting, drawn.committed)
      const rows = [...drawn.committed, ...(tail ? [tail] : [])].flatMap(turn => turn.items.flatMap(item => item.kind === 'message' && item.text === 'typed words'
        ? [{ block: turn.id.startsWith('pending:') && turn === tail }] : []))
      return { waiting: rows.some(row => row.block), shown: rows.length }
    })
  }

  it('waits in the queue above the composer, then, accepted, is in the conversation once and stays there though its echo never arrives', () => {
    expect(project([
      { view: life([typed('queued', true)]), committed: [], active: running },
      { view: life([typed('accepted', true)]), committed: [], active: running },
      { view: life([typed('accepted', true)]), committed: [ended] },
      { view: life([typed('accepted', true)]), committed: [ended] },
    ])).toEqual([{ waiting: false, shown: 0 }, { waiting: false, shown: 1 }, { waiting: false, shown: 1 }, { waiting: false, shown: 1 }])
  })
})
