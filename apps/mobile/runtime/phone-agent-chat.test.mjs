import assert from 'node:assert/strict'
import test from 'node:test'
import { createPhoneChatAccess, phoneChatReadTools } from './phone-agent-chat.mjs'

const self = '10000000-0000-4000-8000-000000000001'
const other = '10000000-0000-4000-8000-000000000002'
const chat = '10000000-0000-4000-8000-000000000003'

function memberTool(presence) {
  const users = [{ id: self, display_name: '手机 Agent', type: 'agent' }, { id: other, display_name: '远端 Agent', type: 'agent' }]
  const cloud = {
    identity: { from: () => ({ select: () => ({ in: async (_column, ids) => ({ data: users.filter((user) => ids.includes(user.id)) }) }) }) },
    rpc: async (schema, method, args) => {
      if (schema === 'chat' && method === 'list_member_ids') {
        assert.equal(args.p_as_user_id, self)
        return users.map((user) => ({ user_id: user.id }))
      }
      assert.equal(schema, 'identity')
      assert.equal(method, 'get_agent_presence_batch')
      assert.deepEqual(args.p_agent_user_ids, [other])
      return presence()
    },
  }
  return phoneChatReadTools({ agent: { agentUserId: self }, cloud, store: { state: { agents: { [self]: { status: 'idle' } } } }, env: { GUGU_HOME: '/tmp/gugu-phone-chat-unit' } }).find((tool) => tool.name === 'message_members')
}

test('member discovery survives presence failure and retains typed addressing plus local status', async () => {
  const tool = memberTool(() => { throw new Error('presence unavailable') })
  const { details } = await tool.execute('read-members', { chat_id: chat })
  assert.equal(details.total, 2)
  assert.match(details.status_unavailable, /presence unavailable/)
  assert.equal(details.items.find((item) => item.is_self).status_from, 'this_machine')
  assert.equal(details.items.find((item) => !item.is_self).user_id, `user:${other}`)
})

test('unknown remote device state stays unknown in member directory', async () => {
  const tool = memberTool(() => ({ results: { [other]: { status: 'presence', presence: { agent_status: 'idle', device_status: null } } } }))
  const { details } = await tool.execute('read-members', { chat_id: chat })
  assert.equal(details.items.find((item) => !item.is_self).host_online, null)
})

// @@@reply-thread — the same rule as the desktop's gugu-im-server.mjs: a reply goes into the thread of the message it
// replies to, else onto the main timeline. The turn that woke the agent (a thread) does not choose it.
test('a reply takes the replied-to message\'s thread, read as the agent; a whisper never goes into a thread', async () => {
  const onMain = '21000000-0000-4000-8000-000000000001', inThread = '22000000-0000-4000-8000-000000000002', root = '20000000-0000-4000-8000-000000000009'
  const rows = [{ id: onMain, seq: 19, thread_root_id: null }, { id: inThread, seq: 21, thread_root_id: root }]
  const reads = []
  const cloud = { rpc: async (schema, method, args) => {
    assert.deepEqual([schema, method, args.p_as, args.p_chat_id], ['chat', 'messages_by_id_as', self, chat])
    reads.push(args.p_id)
    return rows.filter((row) => args.p_id.startsWith('#') ? `#${row.seq}` === args.p_id : row.id.startsWith(args.p_id))
  } }
  const access = createPhoneChatAccess({ agent: { agentUserId: self }, cloud, store: { state: { agents: {} } }, env: { GUGU_HOME: '/tmp/gugu-phone-chat-unit' } })
  assert.deepEqual(await access.replyTarget(`msg:${onMain}`, chat), { replyToMessageId: onMain, threadRootId: null })
  assert.deepEqual(await access.replyTarget('#21', chat), { replyToMessageId: inThread, threadRootId: root })
  assert.deepEqual(await access.replyTarget(inThread.slice(0, 8), chat), { replyToMessageId: inThread, threadRootId: root })
  assert.deepEqual(await access.replyTarget(null, chat), { replyToMessageId: null, threadRootId: null })
  await assert.rejects(access.replyTarget(`msg:${inThread}`, chat, true), /whisper can only go to the main timeline/)
  assert.deepEqual(await access.replyTarget(`msg:${onMain}`, chat, true), { replyToMessageId: onMain, threadRootId: null })
  await assert.rejects(access.replyTarget('#20', chat), /No message #20/)
  // A full id is read too: its thread is a fact of the message, never assumed.
  assert.equal(reads.filter((id) => id === onMain).length, 2)
  // A reference that only names a message (history's thread_root_id) still needs no read for a full id.
  reads.length = 0
  assert.equal(await access.messageId(`msg:${onMain}`, chat, 'thread_root_id'), onMain)
  assert.deepEqual(reads, [])
})

// @@@public-id-as-agent — a public_id resolves as the agent (chat_facts), never through a bare `chats` read judged by
// the owner's token: a topic in a group the agent is in without its owner must resolve by number as it does by UUID.
test('a public_id resolves through chat_facts as the agent; a number it cannot see names no chat', async () => {
  const facts = []
  const cloud = {
    chat: { from: () => { throw new Error('a public_id must not be read from chats with the owner token') } },
    rpc: async (schema, method, args) => {
      assert.deepEqual([schema, method, args.p_as_user_id], ['chat', 'chat_facts', self])
      facts.push(args.p_chat_id)
      return args.p_chat_id === '227405' ? [{ id: chat, kind: 'topic', public_id: 227405 }] : []
    },
  }
  const access = createPhoneChatAccess({ agent: { agentUserId: self }, cloud, store: { state: { agents: {} } }, env: { GUGU_HOME: '/tmp/gugu-phone-chat-unit' } })
  assert.equal(await access.chatId('227405'), chat)
  await assert.rejects(access.chatId('999999'), /chat_id 999999: no conversation you can see has this public_id/)
  assert.deepEqual(facts, ['227405', '999999'])
})
