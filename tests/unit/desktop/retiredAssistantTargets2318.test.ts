import { expect, it } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { sendableConversations, sendablePeople } from '../../../apps/desktop/src/components/chat/forwardMessageUtils'
import { pickerModel } from '../../../apps/desktop/src/components/member-picker/memberPickerModel'
import { unread } from '../../support/testHarness'

// gugu-dev#2318: the retired personal assistant never starts again. Its chat stays an archive to read, but it is no place
// to send to (forwarding, a share's 「发送到」, an App's dispatch) and no one to add to a group.
const ME = 'me', ASSISTANT = 'assistant', AGENT = 'agent'
const dm = (id: string, peer: string): ChatItem => ({ id, kind: 'dm', status: 'active', name: '', peer_user_id: peer, created_at: '2026-01-01T00:00:00Z',
  last_message_at: '2026-01-02T00:00:00Z', last_message_preview: null, ...unread(0), pinned_message_id: null, last_read_seq: 0, next_message_seq: 1 })
const mine = (id: string): ContactUser => ({ id, type: 'agent', display_name: id, owner_user_id: ME, avatar: null, bio: null }) as ContactUser

it('sending lists neither the retired assistant\'s chat nor the assistant itself', () => {
  const chats = [dm('assistant-dm', ASSISTANT), dm('agent-dm', AGENT)]
  const q = { ownerId: ME, query: '', displayName: (c: ChatItem) => c.peer_user_id ?? '', identitiesById: {}, retiredAssistantId: ASSISTANT }
  const sendable = sendableConversations(chats, q)
  expect(sendable.chats.map((c) => c.id)).toEqual(['agent-dm'])
  // Left out of the chats, it must not come back as a person to write to.
  expect(sendablePeople([mine(ASSISTANT), mine(AGENT), mine('agent-2')], sendable.chats, q).map((c) => c.id)).toEqual(['agent-2'])
})

it('a group\'s member candidates leave out the retired assistant', () => {
  const model = pickerModel({ contacts: [mine(ASSISTANT), mine(AGENT)], currentUserId: ME, retiredAssistantId: ASSISTANT,
    devices: [], live: {}, recentChats: new Map(), now: Date.parse('2026-01-03T00:00:00Z'), agentTypeOf: () => null })
  expect(model.agents.map((entry) => entry.contact.id)).toEqual([AGENT])
})
