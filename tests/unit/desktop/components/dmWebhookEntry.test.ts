import { expect, it } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { ownAgentPeer } from '@/components/chat/dmWebhookPeer'

const me = 'me'
const member = (id: string, type: 'human' | 'agent', ownerUserId: string | null = null) =>
  ({ id, type, ownerUserId, displayName: id, avatar: null, email: null }) as MemberProfileCardModel
const chat = (kind: ChatItem['kind']) => ({ id: 'c1', kind }) as ChatItem

it('offers webhooks only in a private chat with the viewer’s own agent', () => {
  const mine = member('a1', 'agent', me)
  expect(ownAgentPeer(chat('dm'), [member(me, 'human'), mine], me)).toBe(mine)
  // Someone else's agent, a person, a group, a topic: the webhook chain refuses all of them.
  expect(ownAgentPeer(chat('dm'), [member(me, 'human'), member('a2', 'agent', 'other')], me)).toBeNull()
  expect(ownAgentPeer(chat('dm'), [member(me, 'human'), member('h2', 'human')], me)).toBeNull()
  expect(ownAgentPeer(chat('group'), [member(me, 'human'), mine], me)).toBeNull()
  expect(ownAgentPeer(chat('topic'), [member(me, 'human'), mine], me)).toBeNull()
  expect(ownAgentPeer(chat('dm'), [member(me, 'human'), mine], null)).toBeNull()
})
