import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPhoneAgentCloud } from './phone-agent-cloud.mjs'
import { deliverPendingPhoneOutbox } from './phone-agent-tools.mjs'

const ownerId = '68a158dd-1832-4671-ac02-ebde330d3d7a'
const now = Math.floor(Date.now() / 1000)
const jwt = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: ownerId, iat: now, exp: now + 3600 })).toString('base64url')}.sig`
const config = { ownerId, supabaseUrl: 'https://phone-host.invalid', supabaseAnonKey: 'public-anon', accessToken: jwt, refreshToken: 'refresh' }
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

/** The journal's pending replies sent through the real cloud client, the server answering each with `answer(id)`. */
async function flush(ids, answer, passes = 1) {
  const sent = [], warned = []
  const cloud = createPhoneAgentCloud(config, () => undefined, async (url, init) => {
    if (String(url).endsWith('/auth/v1/user')) return response({ id: ownerId })
    const id = JSON.parse(init.body).p_message_id
    sent.push(id)
    return answer(id)
  })
  const outbox = Object.fromEntries(ids.map((id) => [id, { id, chatId: 'c-1', agentUserId: 'a-1', toUserIds: null, content: 'done', replyToMessageId: null, isWhisper: false, status: 'pending' }]))
  const store = { state: { outbox }, save: async () => {} }
  try {
    await cloud.start()
    for (let pass = 0; pass < passes; pass++) await deliverPendingPhoneOutbox(cloud, store, async () => {}, (message) => warned.push(message))
  } finally { await cloud.close() }
  return { sent, warned, outbox }
}

test('a pending reply the server refuses is settled with its words and not sent again; the ones after it still go', async () => {
  const refusals = {
    'm-conflict': response({ code: 'PT409', message: 'idempotency conflict for message m-conflict' }, 409),
    'm-removed': response({ code: '42501', message: 'not a member of this chat' }, 403),
  }
  const { sent, warned, outbox } = await flush(['m-conflict', 'm-removed', 'm-fine'], (id) => refusals[id]?.clone() ?? response([{ id }]), 2)
  assert.deepEqual(sent, ['m-conflict', 'm-removed', 'm-fine'])
  assert.deepEqual(Object.values(outbox).map((message) => message.status), ['refused', 'refused', 'sent'])
  assert.equal(outbox['m-conflict'].error, 'send_message_idempotent: idempotency conflict for message m-conflict')
  assert.equal(warned.length, 2)
})

test('a failure that may end differently next time stays pending and does not hold back the ones after it', async () => {
  const failures = {
    'm-offline': () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('pipe'), { code: 'EPIPE' }) }) },
    'm-serialization': () => response({ code: '40001', message: 'could not serialize access' }, 409),
    'm-token': () => response({ code: 'PGRST303', message: 'JWT expired' }, 401),
    'm-gateway': () => response({ message: 'bad gateway' }, 502),
  }
  const ids = [...Object.keys(failures), 'm-fine']
  const { sent, outbox } = await flush(ids, (id) => failures[id]?.() ?? response([{ id }]), 2)
  assert.deepEqual(sent, [...ids, ...Object.keys(failures)])
  assert.deepEqual(Object.values(outbox).map((message) => message.status), ['pending', 'pending', 'pending', 'pending', 'sent'])
})
