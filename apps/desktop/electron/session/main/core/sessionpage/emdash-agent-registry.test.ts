import { afterEach, describe, expect, it, vi } from 'vitest'

const warn = vi.hoisted(() => vi.fn())
vi.mock('../../../../lib/logger', () => ({
  createLogger: () => ({ warn }),
}))

import {
  emdashAgentRegistry,
  registerEmdashAgent,
  resolveLocalSessionPeers,
  unregisterEmdashAgent,
} from '../../../../sessionpage/emdash-agent-registry'
import { SessionpageLocalDeliveryRouter } from '../../../../sessionpage/session-injection'

describe('session peer sidebar titles', () => {
  const binding = { guguAgentUserId: '11111111-1111-4111-8111-111111111111', sessionId: 'conversation-1' }
  const identity = {
    id: binding.guguAgentUserId,
    gugu_number: null,
    display_name: 'Contact name',
  }

  const facts = (sessionId: string, title: string, extra: Record<string, unknown> = {}) => ({
    sessionId,
    title,
    projectName: 'gugu',
    status: null,
    isPinned: false,
    lastInteractedAt: null,
    ...extra,
  })

  it('returns the session-page title separately from the contact identity name, with the sidebar facts', () => {
    expect(resolveLocalSessionPeers(
      [binding],
      [identity],
      [facts(binding.sessionId, 'Review delivery routing', {
        status: { status: 'needs_user', detail: 'approval' },
        isPinned: true,
        lastInteractedAt: '2026-09-26T10:00:00.000Z',
      })],
    )).toEqual([{
      identity: { users: identity },
      sessionId: binding.sessionId,
      title: 'Review delivery routing',
      project: 'gugu',
      status: 'needs_user',
      detail: 'approval',
      pinned: true,
      last_active_at: '2026-09-26T10:00:00.000Z',
    }])
  })

  it('does not advertise the implicit task workspace as a project to the assistant', () => {
    const peers = resolveLocalSessionPeers([binding], [identity], [facts(binding.sessionId, 'Question task', {
      projectId: '00000000-0000-4000-8000-000000000001', projectName: '任务工作区',
    })]);
    expect(peers[0]).toMatchObject({ title: 'Question task', project: '' });
    expect(resolveLocalSessionPeers([binding], [identity], [facts(binding.sessionId, 'Real project task', {
      projectId: 'business-project', projectName: '任务工作区',
    })])[0]?.project).toBe('任务工作区');
  });

  it('#2038 carries the recorded model into each session_peers row', () => {
    const model = { source: 'harness' as const, id: 'gpt-6.2-sol', spawn_model_id: 'gpt-6.2-sol' };
    const peers = resolveLocalSessionPeers([binding], [identity], [facts(binding.sessionId, 'Codex', { model })]);
    expect(peers[0]?.model).toEqual(model);
  });

  it('orders rows most recently active first; never-active rows go last', () => {
    const second = { guguAgentUserId: '22222222-2222-4222-8222-222222222222', sessionId: 'conversation-2' }
    const third = { guguAgentUserId: '33333333-3333-4333-8333-333333333333', sessionId: 'conversation-3' }
    const peers = resolveLocalSessionPeers(
      [binding, second, third],
      [identity, { ...identity, id: second.guguAgentUserId }, { ...identity, id: third.guguAgentUserId }],
      [
        facts(binding.sessionId, 'Never touched'),
        facts(second.sessionId, 'Older', { lastInteractedAt: '2026-09-25T10:00:00.000Z' }),
        facts(third.sessionId, 'Newer', { lastInteractedAt: '2026-09-26T10:00:00.000Z' }),
      ],
    )
    expect(peers.map((peer) => peer.title)).toEqual(['Newer', 'Older', 'Never touched'])
  })

  it('keeps an archived identity label and sorts a tie by the session ID', () => {
    const second = { guguAgentUserId: '22222222-2222-4222-8222-222222222222', sessionId: 'conversation-2' }
    const at = '2026-09-26T10:00:00.000Z'
    const archivedIdentity = { ...identity, gugu_number: 2048, session_archived_at: at }
    const peers = resolveLocalSessionPeers(
      [second, binding],
      [{ ...identity, id: second.guguAgentUserId }, archivedIdentity],
      [facts(second.sessionId, 'Second', { lastInteractedAt: at }), facts(binding.sessionId, 'First', { lastInteractedAt: at })],
    )
    expect(peers.map(peer => peer.sessionId)).toEqual([binding.sessionId, second.sessionId])
    expect(peers[0]?.identity.users).toEqual(archivedIdentity)
    expect(peers[1]?.identity.users).not.toHaveProperty('session_archived_at')
  })

  it('rejects a session mapped to two identities before joining sidebar facts', () => {
    const duplicate = { ...binding, guguAgentUserId: '22222222-2222-4222-8222-222222222222' }
    expect(() => resolveLocalSessionPeers(
      [binding, duplicate], [identity, { ...identity, id: duplicate.guguAgentUserId }], [],
    )).toThrow(`local peers identity lookup: ambiguous sessionId ${binding.sessionId} maps to ${identity.id} and ${duplicate.guguAgentUserId}`)
  })

  it('rejects an identity mapped to a second session', () => {
    const duplicate = { ...binding, sessionId: 'conversation-2' }
    expect(() => resolveLocalSessionPeers(
      [binding, duplicate], [identity], [],
    )).toThrow(`local peers identity lookup: identity ${identity.id} maps to ${binding.sessionId} and ${duplicate.sessionId}`)
  })

  it('reports an unresolved identity before an absent sidebar title', () => {
    expect(() => resolveLocalSessionPeers(
      [binding], [], [],
    )).toThrow(`local peers identity lookup: no identity for mapped session(s): ${identity.id}`)
  })

  it('fails when the session-page title is missing or ambiguous', () => {
    expect(() => resolveLocalSessionPeers(
      [binding],
      [identity],
      [],
    )).toThrow(/no sidebar title/)
    expect(() => resolveLocalSessionPeers(
      [binding],
      [identity],
      [
        facts(binding.sessionId, 'First'),
        facts(binding.sessionId, 'Second'),
      ],
    )).toThrow(/ambiguous sessionId/)
  })
})


describe('ACP inbox delivery goes into session-life', () => {
  afterEach(() => { emdashAgentRegistry.setBridge(null); unregisterEmdashAgent('agent-1') })

  const rig = (state: 'queued' | 'accepted' | 'failed' | 'unknown' = 'queued') => {
    let seq = 0
    const enqueue = vi.fn(() => ({ seq: ++seq, state }))
    emdashAgentRegistry.setBridge({ sessionLife: () => ({ enqueue }), emdashSessionSummaries: async () => [] })
    registerEmdashAgent({ guguAgentUserId: 'agent-1', sessionId: 'conv-1' })
    return { enqueue }
  }
  const row = (id: string) => ({ row: { id, chatId: 'chat-1', seq: 1 } }) as never

  it('the reader\'s unit is enqueued with the rows it settles, whatever the session is doing', async () => {
    const { enqueue } = rig()
    const router = new SessionpageLocalDeliveryRouter([emdashAgentRegistry])
    await expect(router.injectForAgent('agent-1', { id: 'm1', text: 'envelope', sources: [row('m1'), row('m2')] })).resolves.toBe('enqueued')
    expect(enqueue).toHaveBeenCalledExactlyOnceWith({ sessionId: 'conv-1', text: 'envelope', kind: 'inbox-batch',
      sources: [{ agentUserId: 'agent-1', ...(row('m1') as object) }, { agentUserId: 'agent-1', ...(row('m2') as object) }] })
  })

  // The delivery command that brought a unit waits for its row: accepted completes it, a disclosed failure fails it with
  // that failure (the command records its reason), a retained row leaves it waiting.
  it('the unit completes when session-life settles its row, and fails with the failure the host disclosed', async () => {
    rig()
    const router = new SessionpageLocalDeliveryRouter([emdashAgentRegistry])
    const accepted = await router.injectForAgentWithCompletion('agent-1', { id: 'm1', text: 'a', sources: [row('m1')] })
    const failed = await router.injectForAgentWithCompletion('agent-1', { id: 'm2', text: 'b', sources: [row('m2')] })
    if (typeof accepted === 'string' || typeof failed === 'string') throw new Error('expected a completion')
    expect(accepted.verdict).toBe('enqueued')
    const failure = new Error('disclosed')
    emdashAgentRegistry.settleInbox([{ sessionId: 'conv-1', seq: 1 }])
    emdashAgentRegistry.settleInbox([{ sessionId: 'conv-1', seq: 2 }], failure)
    await expect(accepted.completion).resolves.toBeUndefined()
    await expect(failed.completion).rejects.toBe(failure)
  })

  it('a unit without cloud sources has nothing to wait for', async () => {
    rig()
    const result = await new SessionpageLocalDeliveryRouter([emdashAgentRegistry]).injectForAgentWithCompletion('agent-1', { id: 'm1', text: 'rename', sources: [] })
    if (typeof result === 'string') throw new Error('expected a completion')
    await expect(result.completion).resolves.toBeUndefined()
  })

  it.each(['accepted', 'failed', 'unknown'] as const)('a repeated %s receipt settles immediately instead of waiting forever', async state => {
    rig(state)
    const result = await new SessionpageLocalDeliveryRouter([emdashAgentRegistry]).injectForAgentWithCompletion('agent-1', { id: 'transport', text: 'body', sources: [row('cloud')] })
    if (typeof result === 'string') throw new Error('expected a completion')
    if (state === 'accepted') await expect(result.completion).resolves.toBeUndefined()
    else await expect(result.completion).rejects.toMatchObject({ reason: state === 'unknown' ? 'outcomeUnknown' : 'generic' })
  })

  it('nothing injects into an ACP session directly', async () => {
    rig()
    await expect(emdashAgentRegistry.tryInjectSessionMessage('conv-1')).rejects.toThrow(/only through session-life/)
  })
})

// Regression: the platform-credential recovery gate resolves the gugu-acp owner and awaits its `waitUntilReady`
// before publishing `live`. The registry is that owner (deliveryTargetName 'gugu-acp'); when it lacked the method the
// gate threw `sessionpage owner gugu-acp has no admission waiter`, so group @-inbox messages were dropped.
describe('gugu-acp credential-recovery admission waiter', () => {
  afterEach(() => emdashAgentRegistry.setBridge(null))

  const summary = (extra: Record<string, unknown> = {}) =>
    ({ sessionId: 'conv-1', providerId: 'claude', lifecycle: 'resume', isGenerating: false, ...extra })
  const bridgeWith = (summaries: ReturnType<typeof summary>[]) =>
    ({ sessionLife: () => ({ enqueue: vi.fn() }), emdashSessionSummaries: async () => summaries }) as never

  it('resolves once the reopened ACP session is live in the host summaries', async () => {
    emdashAgentRegistry.setBridge(bridgeWith([summary()]))
    await expect(emdashAgentRegistry.waitUntilReady('conv-1')).resolves.toBeUndefined()
  })

  it('fails loud when the session is absent after reopen (never silently ready)', async () => {
    emdashAgentRegistry.setBridge(bridgeWith([]))
    await expect(emdashAgentRegistry.waitUntilReady('conv-1')).rejects.toThrow(/is not live after reopen/)
  })

  it('fails loud when the reopened session is closing (never silently ready)', async () => {
    emdashAgentRegistry.setBridge(bridgeWith([summary({ closing: true })]))
    await expect(emdashAgentRegistry.waitUntilReady('conv-1')).rejects.toThrow(/is not live after reopen/)
  })
})
