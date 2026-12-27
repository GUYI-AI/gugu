import { expect, it, vi } from 'vitest'
import { topicService } from '../../../../apps/desktop/src/lib/groups/topics'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  chatDb: { rpc },
  getCurrentAuthUserId: async () => 'viewer',
}))

it('returns topic rows in order, a topic opened without a source among them, and omits a row without a chat', async () => {
  rpc.mockResolvedValueOnce({ error: null, data: [
    { chat_id: 'first', source_message_id: 'one', name: 'First', message_count: '3', is_participant: true },
    { chat_id: 'sourceless', source_message_id: null, name: 'Release notes' },
    { name: 'No chat' },
    { chat_id: 'last', source_message_id: 'two', name: 'Last', participant_count: '2' },
  ] })
  await expect(topicService.listTopicsOfChat('group')).resolves.toEqual([
    { chat_id: 'first', name: 'First', source_message_id: 'one', creator_user_id: null, last_message_at: null, message_count: 3, participant_count: 0, is_participant: true },
    { chat_id: 'sourceless', name: 'Release notes', source_message_id: null, creator_user_id: null, last_message_at: null, message_count: 0, participant_count: 0, is_participant: false },
    { chat_id: 'last', name: 'Last', source_message_id: 'two', creator_user_id: null, last_message_at: null, message_count: 0, participant_count: 2, is_participant: false },
  ])
})

it('opens a topic without a source: it comes back with none', async () => {
  rpc.mockResolvedValueOnce({ error: null, data: [{ chat_id: 'topic', public_id: 7, name: 'Release notes', source_chat_id: 'group', source_message_id: null, creator_user_id: 'viewer' }] })
  await expect(topicService.createTopic({ sourceChatId: 'group', name: 'Release notes' })).resolves.toEqual(
    { chat_id: 'topic', public_id: 7, name: 'Release notes', source_chat_id: 'group', source_message_id: null, creator_user_id: 'viewer' })
  expect(rpc).toHaveBeenLastCalledWith('create_topic', { p_source_chat_id: 'group', p_source_message_id: null, p_name: 'Release notes', p_member_user_ids: null })
})

it('a topic list answered without a body is a failed read, and an archive requires its receipt', async () => {
  // A topic left out of an answer is gone (@@@watcher-topics): a 200 with no body must not read as "no topics".
  rpc.mockResolvedValueOnce({ error: null, data: null })
  await expect(topicService.listTopicsOfChat('group', 'topic')).rejects.toThrow('list_topics_of_chat answered without rows')
  expect(rpc).toHaveBeenLastCalledWith('list_topics_of_chat', { p_source_chat_id: 'group', p_topic_chat_id: 'topic' })

  for (const data of [null, { chat_id: 'other', status: 'archived' }, { chat_id: 'topic', status: 'active' }]) {
    rpc.mockResolvedValueOnce({ error: null, data })
    await expect(topicService.archiveTopic('topic')).rejects.toThrow('database did not confirm topic deletion')
  }
  // The receipt carries my seat's list version after it (@@@list-v); one without it is not a receipt.
  rpc.mockResolvedValueOnce({ error: null, data: { chat_id: 'topic', status: 'archived' } })
  await expect(topicService.archiveTopic('topic')).rejects.toThrow('list_v')
  rpc.mockResolvedValueOnce({ error: null, data: { chat_id: 'topic', status: 'archived', list_v: '12' } })
  await expect(topicService.archiveTopic('topic')).resolves.toBe('12')
})
