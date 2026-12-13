import { describe, expect, it } from 'vitest'
import { renderDeliveryEnvelope, readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { DELIVERY_POLICY, deliverySource, type InboxRowOrigin } from '@gugu/core/local/delivery/policy'

const row = (over: Partial<InboxRowOrigin>): InboxRowOrigin => ({ chatKind: 'group', senderUserId: 'u', senderType: 'human', ...over })

describe('deliverySource', () => {
  it('reads a row\'s source from its own facts', () => {
    expect(deliverySource([])).toBe('local')
    expect(deliverySource([row({})])).toBe('room')
    expect(deliverySource([row({ chatKind: 'topic' })])).toBe('room')
    expect(deliverySource([row({ chatKind: 'dm' })])).toBe('ownerDm')
    expect(deliverySource([row({ chatKind: 'dm', senderType: null })])).toBe('ownerDm')
    expect(deliverySource([row({ chatKind: 'dm', senderType: 'agent' })])).toBe('agentDm')
    // No identity.users sender: a Gugu system row, or a webhook's.
    expect(deliverySource([row({ chatKind: 'dm', senderUserId: null })])).toBe('agentDm')
    expect(deliverySource([row({ chatKind: 'dm', viaWebhook: { id: 'w', name: 'hook' } })])).toBe('agentDm')
    expect(deliverySource([row({ chatKind: 'dm', app: { source: 's', key: 'k', seq: 1, envelope: '' } })])).toBe('app')
  })

  it('rows handed over as one are the owner\'s only when every one is', () => {
    expect(deliverySource([row({ chatKind: 'dm' }), row({ chatKind: 'dm' })])).toBe('ownerDm')
    expect(deliverySource([row({ chatKind: 'dm' }), row({})])).toBe('room')
    expect(deliverySource([row({ chatKind: 'dm' }), row({ chatKind: 'dm', senderType: 'agent' })])).toBe('agentDm')
  })

  it('only the owner\'s private-chat message waits for the agent', () => {
    expect(Object.entries(DELIVERY_POLICY).filter(([, policy]) => policy.whenBusy === 'wait').map(([source]) => source)).toEqual(['ownerDm'])
  })

  // The rule this table replaced read the rendered envelope: route chat, a human sender, a private chat. The envelope
  // gets those three from the same row facts, so both name the same rows.
  it('names the rows the envelope would have named', () => {
    const cases: Array<{ chatKind: 'dm' | 'group'; fromType?: 'human' | 'agent' | 'webhook'; senderType: string | null; senderUserId: string | null; viaWebhook?: unknown }> = [
      { chatKind: 'dm', fromType: 'human', senderType: 'human', senderUserId: 'u' },
      { chatKind: 'dm', fromType: 'agent', senderType: 'agent', senderUserId: 'u' },
      { chatKind: 'group', fromType: 'human', senderType: 'human', senderUserId: 'u' },
      { chatKind: 'dm', fromType: 'webhook', senderType: null, senderUserId: null, viaWebhook: { id: 'w', name: 'hook' } },
      { chatKind: 'dm', senderType: null, senderUserId: null },
    ]
    for (const c of cases) {
      const text = renderDeliveryEnvelope({ route: 'chat', chat: 'c', chatKind: c.chatKind, from: 'S', fromId: 'user:u',
        ...(c.fromType ? { fromType: c.fromType } : {}), messageId: 'msg:1', at: '2026-12-13 20:00 UTC', content: 'x' })
      const facts = readDeliveryEnvelope(text)!.segments[0]!.facts!
      const byEnvelope = facts.route === 'chat' && facts.fromType === 'human' && facts.chatKind === 'dm'
      expect(deliverySource([row(c)]) === 'ownerDm').toBe(byEnvelope)
    }
  })
})
