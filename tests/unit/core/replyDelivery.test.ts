import { expect, it } from 'vitest'
import { resolveReplyDelivery } from '@gugu/core/shared/replyDelivery'

/** `me` owns the agents `mine` and `other`. */
const reply = (me: string | undefined, from: string | null, ...to: string[]) => resolveReplyDelivery({
  senderUserId: me, source: { is_whisper: true, sender_user_id: from, to_user_ids: to },
  ownsAgent: (id) => me === 'me' && (id === 'mine' || id === 'other'),
})?.toUserIds[0] ?? null

it.each([
  ['the other end of my own whisper', 'me', 'me', 'bob', 'bob'],
  ['the sender of a whisper to me', 'me', 'bob', 'me', 'bob'],
  ['my agent, which someone whispered to', 'me', 'bob', 'mine', 'mine'],
  ['my agent, which whispered to someone', 'me', 'mine', 'bob', 'mine'],
  ['the author when both ends are my agents', 'me', 'mine', 'other', 'mine'],
  ['my agent, which whispered to me', 'me', 'mine', 'me', 'mine'],
  ['my agent, which a system notice went to', 'me', null, 'mine', 'mine'],
  ['an agent answering the whisper it received', 'mine', 'bob', 'mine', 'bob'],
])('answers %s', (_case, me, from, to, peer) => {
  expect(reply(me, from, to)).toBe(peer)
})

it.each([
  ['an account outside both ends that owns neither', 'carol', 'bob', ['dan']],
  ['no signed-in account', undefined, 'bob', ['mine']],
  ['an agent answering a notice that only it received', 'mine', null, ['mine']],
  ['a whisper from before one recipient became the rule', 'me', 'bob', ['me', 'dan']],
])('has nobody to answer for %s', (_case, me, from, to) => {
  expect(reply(me, from, ...to)).toBeNull()
})

it('sends a reply made public wherever it is addressed', () => {
  expect(resolveReplyDelivery({ senderUserId: 'me', whisper: false, toUserIds: [],
    source: { is_whisper: true, sender_user_id: 'mine', to_user_ids: ['bob'] } })).toEqual({ toUserIds: [], isWhisper: false })
})
