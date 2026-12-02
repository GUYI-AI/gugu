import { expect, it } from 'vitest'
import { placesOfChats, type PlaceChat } from '@shared/extensions/app-places'
import { HERE_ALL } from '@shared/extensions/host-actions'

const date = '2026-12-01T10:00:00Z'
function chat(id: string, kind: PlaceChat['kind'], fields: Partial<PlaceChat> = {}): PlaceChat {
  return { id, kind, status: 'active', name: id, last_message_at: null, ...fields }
}

it('orders visible places by scope and uses the current member identities', () => {
  const options = { me: 'owner', here: true, enabled: new Set([HERE_ALL, 'my-dm']), projects: new Set(['group']) }
  const chats = [
    chat('group', 'group', { member_user_ids: ['owner', 'mine'], last_message_at: date }),
    chat('topic-a', 'topic', { source_chat_id: 'group' }),
    chat('my-dm', 'dm', { member_user_ids: ['owner', 'mine'] }),
    chat('external-dm', 'dm', { peer_user_id: 'external' }),
    chat('topic-b', 'topic', { source_chat_id: 'group' }),
  ]
  expect(placesOfChats(chats, {
    mine: { display_name: 'My agent', agentOf: 'owner' },
    external: { display_name: 'External agent', agentOf: 'someone else' },
  }, options)).toEqual([
    { id: HERE_ALL, kind: 'here', enabled: true },
    { id: 'my-dm', kind: 'agent', agentId: 'mine', name: 'My agent', avatar: null, enabled: true, lastAt: null },
    { id: 'group', kind: 'group', name: 'group', project: true, enabled: false, avatar: null, memberCount: 2, lastAt: date, topics: ['topic-a', 'topic-b'] },
  ])
})

it('uses the explicit private peer before any member fallback and fills empty group metadata', () => {
  const chats = [
    chat('conflicting-dm', 'dm', { peer_user_id: 'unknown', member_user_ids: ['owner', 'mine'] }),
    chat('group', 'group'),
  ]
  expect(placesOfChats(chats, { mine: { display_name: 'My agent', agentOf: 'owner' } }, { me: 'owner', enabled: new Set() })).toEqual([
    { id: 'group', kind: 'group', name: 'group', project: false, enabled: false, avatar: null, memberCount: 0, lastAt: null, topics: [] },
  ])
})
