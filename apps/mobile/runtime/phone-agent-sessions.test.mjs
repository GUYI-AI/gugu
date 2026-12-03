import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openPhoneAgentStore } from './phone-agent-store.mjs'
import { createPhoneSessionTools } from './phone-agent-sessions.mjs'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'phone-session-message-'))
  const store = await openPhoneAgentStore(root, randomUUID())
  const agent = { agentUserId: randomUUID(), sessionId: randomUUID(), displayName: 'sender' }
  const receiver = { agentUserId: randomUUID(), sessionId: randomUUID() }
  store.state.agents = { [agent.agentUserId]: agent, [receiver.agentUserId]: receiver }
  const job = { id: randomUUID(), usedGroups: [] }
  const delivered = []
  const tools = createPhoneSessionTools({ agent, job, store, cloud: {}, deviceId: 'this-phone', requester: {},
    authorize: async () => undefined,
    invoke: async (_method, [_caller, action]) => {
      delivered.push(action)
      return { recipients: [{ to: `session:${receiver.sessionId}`, status: 'delivered' }] }
    }, emit: () => undefined,
  })
  return { receiver, delivered, send: tools.find(tool => tool.name === 'session_message'), close: () => rm(root, { recursive: true, force: true }) }
}

// gugu-dev#2033: sessions hand files over by local path or a group folder link; session_message carries none.
test('phone session_message refuses files, says how to hand them over, and sends nothing', async () => {
  const fx = await fixture()
  try {
    assert.equal(fx.send.parameters.properties.files, undefined)
    await assert.rejects(fx.send.execute('call-one', { to: [`session:${fx.receiver.sessionId}`], text: 'here', files: [{ file_path: join(tmpdir(), 'unsent.bin') }] }),
      /no longer carries files; nothing was sent.*local path.*file_put/s)
    assert.equal(fx.delivered.length, 0)
  } finally { await fx.close() }
})

test('the phone session tool offers no work report', async () => {
  const fx = await fixture()
  try {
    assert.equal(fx.send.parameters.properties.work_result, undefined)
  } finally { await fx.close() }
})
