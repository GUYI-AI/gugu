import { describe, expect, it } from 'vitest'
import { arrivalHint, buildAgentDeliveryEnvelope, foldDeliveryEnvelope, readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

describe('reply guidance for shared conversations', () => {
  it.each(['group', 'topic'] as const)('keeps working after an acknowledgement and stops with no recap in a %s', kind => {
    const hint = arrivalHint('chat', null, kind)
    expect(hint).toContain('reply with message_send')
    expect(hint).toContain('After an acknowledgement, keep working and reply in the same chat')
    expect(hint).toContain('without repeating the answer or adding a separate summary')
    expect(hint).toContain('shown to your owner in their DM')
    expect(hint).toContain('failed or unconfirmed send')
  })

  it('keeps the owner DM, notices and unshared routes without the recap warning', () => {
    expect(arrivalHint('chat', null, 'dm', true)).toContain('<gugu_transport>')
    expect(arrivalHint('chat', null, 'dm')).toContain('without repeating the answer')
    expect(arrivalHint('session-direct')).toContain('reply with session_message')
    expect(arrivalHint('session-direct')).toContain('without repeating the answer')
    expect(arrivalHint('chat', 'notice', 'group')).not.toContain('separate summary')
    expect(arrivalHint('scheduled')).not.toContain('separate summary')
    expect(arrivalHint('system')).not.toContain('separate summary')
  })
})

// A session's transcript keeps envelopes written before threads were removed: they still read, minus the thread.
describe('an envelope recorded with a thread', () => {
  it('reads as a plain delivery: same message, same body, no thread facts', () => {
    const old = '<gugu_delivery route="chat" from="Ann" from_id="user:44444444-4444-4444-8444-444444444444" chat="7" chat_kind="group"'
      + ' thread="msg:61000000-0000-4000-8000-000000000001" msg="msg:33333333-3333-4333-8333-333333333333" at="t">\n'
      + '  <thread_context><![CDATA[[10:00] Ann: root]]></thread_context>\n<![CDATA[hi]]>\n</gugu_delivery>'
    const segment = readDeliveryEnvelope(old)?.segments[0]
    expect(segment?.body).toBe('hi')
    expect(segment?.facts).toMatchObject({ messageId: 'msg:33333333-3333-4333-8333-333333333333', chat: '7' })
    expect(segment?.facts).not.toHaveProperty('thread')
    expect(segment?.facts).not.toHaveProperty('threadContext')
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
