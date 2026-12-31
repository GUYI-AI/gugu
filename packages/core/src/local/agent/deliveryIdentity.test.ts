import { describe, expect, it } from 'vitest'
import { mergeDeliveryEnvelopes, renderDeliveryEnvelope } from './deliveryEnvelope'
import { deliveryIdentityIndex, deliveryInputIndex, matchesDeliveryIdentity } from './deliveryIdentity'

const envelope = (source: string) => renderDeliveryEnvelope({ route: 'chat', from: 'Peer', fromType: 'agent', fromId: 'user:peer',
  chat: 'room', messageId: `msg:${source}`, at: '2026-12-01 04:00 UTC+0', content: `about ${source}` })
const long = (n: number) => `22222222-0000-4000-8000-${String(n).padStart(12, '0')}`

// Every way the rule matches, and the near misses: an id inside another, a batch, part of a batch, plain prose.
const inputs = [
  { id: long(1), text: envelope('s1') },
  { id: long(2), text: mergeDeliveryEnvelopes([envelope('s2'), envelope('s3')]) },
  { id: long(3), text: 'plain words' },
  { id: 'short', text: 'plain words' },
  { id: long(4), text: envelope('s4') },
  { id: long(5), text: envelope('s5') },
  { id: 'client-5', text: envelope('s9') },
]
const messages = [
  { id: 'native-a', text: 'plain words' },
  { id: `msg_gugu_${long(3)}`, text: 'other words' },
  { id: 'native-b', text: envelope('s3') },
  { id: 'native-c', text: mergeDeliveryEnvelopes([envelope('s3'), envelope('s2'), envelope('s8')]) },
  { id: 'xshortx', text: 'plain words' },
  { id: 'short', text: '' },
  { id: 'native-d', text: envelope('s1'), clientMessageId: long(5) },
  { id: 'native-e', text: envelope('s1') },
  { id: 'native-f', text: '', clientMessageId: 'client-5' },
  { id: long(4), text: '' },
]

describe('an input is echoed', () => {
  it.each([
    ['by the message of its own id', long(3)],
    ['where a harness joined its id to a prefix', `msg_gugu_${long(3)}`],
    ['where its id stands between others', `${long(8)}:message:${long(3)}:0`],
  ])('%s', (_, id) => {
    expect(matchesDeliveryIdentity({ id: long(3), text: 'plain words' }, { id, text: '' })).toBe(true)
  })

  it('not by the same words, a short id inside another, or part of its batch', () => {
    expect(matchesDeliveryIdentity({ id: long(3), text: 'plain words' }, { id: 'native', text: 'plain words' })).toBe(false)
    expect(matchesDeliveryIdentity({ id: 'short', text: '' }, { id: 'a:short:b', text: '' })).toBe(false)
    expect(matchesDeliveryIdentity(inputs[1]!, { id: 'native', text: envelope('s2') })).toBe(false)
  })
})

describe('the delivery identity indexes', () => {
  it('find, for every input, the first message matchesDeliveryIdentity matches', () => {
    const index = deliveryIdentityIndex(messages)
    for (const input of inputs) expect(index.first(input)).toBe(messages.find(message => matchesDeliveryIdentity(input, message)))
  })

  it('find, for every message, every input matchesDeliveryIdentity matches, in order', () => {
    const index = deliveryInputIndex(inputs)
    for (const message of messages) {
      expect(index.matching(message)).toEqual(inputs.flatMap((input, at) => (matchesDeliveryIdentity(input, message) ? [at] : [])))
    }
  })

  it('match something in each of the ways', () => {
    const index = deliveryIdentityIndex(messages)
    expect(inputs.map(input => index.first(input)?.id ?? null)).toEqual(
      ['native-d', 'native-c', `msg_gugu_${long(3)}`, 'short', long(4), 'native-d', 'native-f'])
  })
})
