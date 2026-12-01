import { describe, expect, it } from 'vitest'
import { buildAgentDeliveryEnvelope, foldDeliveryEnvelope, readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { buildThreadBootstrapBody } from '@gugu/core/local/agent/threadBootstrap'

// An envelope's ids are typed as the tools take them: `thread=` is passed to message_history's thread_root_id as written.
describe('delivery envelope thread', () => {
  it('writes the thread root as a msg: id, like msg=', () => {
    const root = '61000000-0000-4000-8000-000000000001'
    const envelope = buildAgentDeliveryEnvelope({
      guguUserId: '11111111-1111-4111-8111-111111111111',
      chatId: '22222222-2222-4222-8222-222222222222',
      messageId: '33333333-3333-4333-8333-333333333333',
      senderUserId: '44444444-4444-4444-8444-444444444444',
      content: 'hi',
      replyTo: null,
      threadRootId: root,
    }, new Map(), { publicId: null, name: 'g', kind: 'group' }, '2026-11-27T00:00:00.000Z')
    expect(envelope).toContain(`thread="msg:${root}"`)
  })
})

describe('delivery envelope seq', () => {
  const base = {
    guguUserId: '11111111-1111-4111-8111-111111111111',
    chatId: '22222222-2222-4222-8222-222222222222',
    messageId: '33333333-3333-4333-8333-333333333333',
    senderUserId: '44444444-4444-4444-8444-444444444444',
    content: 'hi',
    replyTo: null,
    threadRootId: null,
  }
  it('carries the row seq beside msg and reads it back; a row without one has no seq', () => {
    const envelope = buildAgentDeliveryEnvelope({ ...base, seq: 19207 }, new Map(), { publicId: 7, name: 'g', kind: 'group' }, 't')
    expect(envelope).toContain(`msg="msg:${base.messageId}" seq="19207"`)
    expect(readDeliveryEnvelope(envelope)?.segments[0]?.facts?.seq).toBe(19207)
    const without = buildAgentDeliveryEnvelope(base, new Map(), { publicId: 7, name: 'g', kind: 'group' }, 't')
    expect(without).not.toContain('seq=')
    expect(readDeliveryEnvelope(without)?.segments[0]?.facts).not.toHaveProperty('seq')
  })
  it('keeps seq when a delivery is folded', () => {
    const envelope = buildAgentDeliveryEnvelope({ ...base, seq: 5 }, new Map(), { publicId: 7, name: 'g', kind: 'group' }, 't')
    expect(readDeliveryEnvelope(foldDeliveryEnvelope(envelope, 1)!)?.segments[0]?.facts?.seq).toBe(5)
  })
})

describe('thread context seq', () => {
  it('prefixes each line with #seq when the row has one', () => {
    const body = buildThreadBootstrapBody([
      { senderUserId: 'a', content: 'root', createdAt: '2026-11-29T10:00:00Z', seq: 19 },
      { senderUserId: 'b', content: 'old backend', createdAt: '2026-11-29T10:01:00Z' },
    ], { selfAgentUserId: 'b', labelFor: () => 'Ann' })
    expect(body).toContain('[10:00] #19 Ann: root')
    expect(body).toContain('[10:01] you (this agent): old backend')
  })
})
