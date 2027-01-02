// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { sendableConversations, sendablePeople } from '../../../apps/desktop/src/components/chat/forwardMessageUtils'
import { pickerModel } from '../../../apps/desktop/src/components/member-picker/memberPickerModel'
import { contactWithProfile, unread } from '../../support/testHarness'

// gugu-dev#2318: the retired personal assistant never starts again. Its chat stays an archive to read, but it is no place
// to send to (forwarding, a share's 「发送到」, an App's dispatch) and no one to add to a group.
const ME = 'me', ASSISTANT = 'assistant', AGENT = 'agent'
const dm = (id: string, peer: string): ChatItem => ({ id, kind: 'dm', status: 'active', name: '', peer_user_id: peer, created_at: '2026-01-01T00:00:00Z',
  last_message_at: '2026-01-02T00:00:00Z', last_message_preview: null, ...unread(0), pinned_message_id: null, last_read_seq: 0, next_message_seq: 1 })
const mine = (id: string) => contactWithProfile({ id, type: 'agent', display_name: id, owner_user_id: ME, openable: true })

it('sending lists neither the retired assistant\'s chat nor the assistant itself', () => {
  const chats = [dm('assistant-dm', ASSISTANT), dm('agent-dm', AGENT)]
  const q = { ownerId: ME, displayName: (c: ChatItem) => c.peer_user_id ?? '', identitiesById: {}, profilesById: {}, retiredAssistantId: ASSISTANT }
  const sendable = sendableConversations(chats, q)
  expect(sendable.map((c) => c.id)).toEqual(['agent-dm'])
  // Left out of the chats, it must not come back as a person to write to.
  expect(sendablePeople([mine(ASSISTANT), mine(AGENT), mine('agent-2')], q).map((c) => c.sameAs)).toEqual([AGENT, 'agent-2'])
})

it('a group\'s member candidates leave out the retired assistant', () => {
  const model = pickerModel({ contacts: [mine(ASSISTANT), mine(AGENT)], currentUserId: ME, retiredAssistantId: ASSISTANT,
    devices: [], live: {}, recentChats: new Map(), now: Date.parse('2026-01-03T00:00:00Z') })
  expect(model.agents.map((entry) => entry.contact.id)).toEqual([AGENT])
})

it.each(['removed_at', 'session_archived_at'] as const)('a cached DM and contact do not make an owned agent with %s sendable', field => {
  const archived = { ...mine(AGENT), [field]: '2026-01-03T00:00:00Z' }, live = mine('live')
  const q = { ownerId: ME, displayName: (chat: ChatItem) => chat.id, identitiesById: { [AGENT]: archived, live }, profilesById: { [AGENT]: field === 'session_archived_at' ? { session_archived_at: '2026-01-03T00:00:00Z' } : undefined } }
  expect(sendableConversations([dm('old', AGENT), dm('active', live.id)], q).map(chat => chat.id)).toEqual(['active'])
  expect(sendablePeople([archived, live], q).map(contact => contact.sameAs)).toEqual(['live'])
})
