import previous from '../../../tests/fixtures/session-input-with-files.json' with { type: 'json' }
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openPhoneAgentStore } from './phone-agent-store.mjs'
import { createPhoneTaskApi } from './phone-agent-task-api.mjs'

test('replaying an attachment admitted before update confirms the same stored job', async () => {
  const { ownerId, input, job } = previous
  const store = { state: { jobs: { [job.id]: structuredClone(job) } }, save: async () => {} }
  const api = createPhoneTaskApi({ ownerId, store, admit: () => assert.fail('already admitted') })
  const replay = request => api('sessionTimeline.sessionSend', [request], input.clientRequestId)
  assert.deepEqual((await replay(input)).value, { accepted: true, admission: 'accepted', messageId: job.id })
  assert.deepEqual(Object.keys(store.state.jobs), [job.id])
  await assert.rejects(replay({ ...input, text: 'different request' }), { admission: 'uncertain' })
  await assert.rejects(replay({ ...input, files: [{ ...input.files[0], itemId: randomUUID() }] }), { admission: 'uncertain' })
})

test('local history remains readable without live identity ownership while mutations remain denied', async () => {
  const agent = { sessionId: randomUUID(), agentUserId: randomUUID(), ownershipError: 'identity moved' }
  let verified = 0, admitted = 0, reads = 0
  const api = createPhoneTaskApi({ ownerId: randomUUID(), store: { state: { jobs: {} } }, findSession: () => agent,
    verifyAgent: async () => { verified++; throw Object.assign(new Error('not owner'), { code: 'not_granted' }) },
    admit: async () => { admitted++ },
    timelines: Object.fromEntries(['snapshot', 'after', 'older'].map(method => [method, async row => { assert.equal(row, agent); reads++; return 'local history' }])),
  })
  for (const method of ['sessionSnapshot', 'sessionAfter', 'sessionOlder']) {
    assert.equal((await api(`sessionTimeline.${method}`, [{ conversationId: agent.sessionId }])).value, 'local history')
  }
  assert.equal(verified, 0)
  assert.equal(reads, 3)
  await assert.rejects(api('sessionTimeline.sessionSend', [{ conversationId: agent.sessionId, text: 'new input', clientRequestId: randomUUID() }]), { code: 'not_granted' })
  assert.equal(verified, 1)
  assert.equal(admitted, 0)
})

test('admission sends the words as written (file links included); a legacy client\'s file lines follow its words; replays and following text', async () => {
  const store = { state: { jobs: {} }, save: async () => {} }
  const agent = { sessionId: randomUUID(), agentUserId: randomUUID() }
  const inputs = []
  const api = createPhoneTaskApi({ ownerId: randomUUID(), store, findSession: () => agent, verifyAgent: async () => {},
    admit: async input => { if (!store.state.jobs[input.id]) { store.state.jobs[input.id] = input; inputs.push(input) } },
  })
  const itemId = randomUUID()
  const input = { conversationId: agent.sessionId, text: `original caption\n\n[brief.txt](gugu-file://${itemId})`, clientRequestId: randomUUID() }
  const first = await api('sessionTimeline.sessionSend', [input], randomUUID())
  assert.deepEqual(Object.keys(first.value).sort(), ['accepted', 'admission', 'messageId'])
  assert.equal(inputs[0].prompt, input.text)
  assert.equal('files' in inputs[0], false)
  assert.equal(inputs[0].clientMessageId, input.clientRequestId)
  assert.deepEqual(await api('sessionTimeline.sessionSend', [input], randomUUID()), first)
  const legacy = { conversationId: agent.sessionId, text: 'old caption', clientRequestId: randomUUID(), files: [{ itemId, name: 'brief.txt', promptText: '[附件] brief.txt (text/plain)' }] }
  const old = await api('sessionTimeline.sessionSend', [legacy], randomUUID())
  assert.equal(inputs[1].prompt, 'old caption\n\n[附件] brief.txt (text/plain)')
  assert.deepEqual(await api('sessionTimeline.sessionSend', [legacy], randomUUID()), old)
  await api('sessionTimeline.sessionSend', [{ conversationId: agent.sessionId, text: 'following text', clientRequestId: randomUUID() }], randomUUID())
  assert.equal(inputs[2].prompt, 'following text')
})

test('admission keeps comments beside the words, refuses a malformed one, and a replay with other comments is not the same input', async () => {
  const store = { state: { jobs: {} }, save: async () => {} }
  const agent = { sessionId: randomUUID(), agentUserId: randomUUID() }
  const inputs = []
  const api = createPhoneTaskApi({ ownerId: randomUUID(), store, findSession: () => agent, verifyAgent: async () => {},
    admit: async input => { if (!store.state.jobs[input.id]) { store.state.jobs[input.id] = input; inputs.push(input) } } })
  const annotations = [{ number: 1, target: 'docs/index.html', comment: 'Make it red', promptText: 'Comment:\nMake it red' }]
  const input = { conversationId: agent.sessionId, text: '', annotations, clientRequestId: randomUUID() }
  await api('sessionTimeline.sessionSend', [input], randomUUID())
  assert.equal(inputs[0].prompt, '')
  assert.deepEqual(inputs[0].annotations, annotations)
  await assert.rejects(api('sessionTimeline.sessionSend', [{ ...input, annotations: [{ ...annotations[0], comment: 'changed' }] }], randomUUID()), { admission: 'uncertain' })
  await assert.rejects(api('sessionTimeline.sessionSend', [{ ...input, clientRequestId: randomUUID(), annotations: [{ number: 1 }] }], randomUUID()), { code: 'invalid_args' })
})

test('the same seen action persists the phone host read bit, preserves the error and fails without dismissing it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-phone-seen-'))
  try {
    const ownerId = randomUUID(), agentId = randomUUID(), sessionId = randomUUID()
    const store = await openPhoneAgentStore(root, ownerId)
    const agent = { agentUserId: agentId, sessionId, status: 'error', lastError: 'original failure', agentStatusSeen: 0 }
    store.state.agents[agentId] = agent
    await store.save()
    let published = 0
    const api = createPhoneTaskApi({ store, findSession: id => { assert.equal(id, sessionId); return agent }, publish: () => published++ })
    // As another device gets it: the answer goes as JSON, which drops an undefined value, and the caller takes that for none.
    assert.deepEqual(JSON.parse(JSON.stringify(await api('sessions.markSessionSeen', [sessionId]))), { value: null })
    const path = join(store.directory, 'host.json')
    const saved = JSON.parse(await readFile(path, 'utf8')).agents[agentId]
    assert.equal(saved.agentStatusSeen, 1)
    assert.equal(saved.status, 'error')
    assert.equal(saved.lastError, 'original failure')
    assert.equal(published, 1)
    agent.agentStatusSeen = 0
    await rename(path, `${path}.previous`)
    await mkdir(path)
    await assert.rejects(api('sessions.markSessionSeen', [sessionId]), error => ['EISDIR', 'EPERM', 'ENOTEMPTY'].includes(error.code))
    assert.equal(agent.agentStatusSeen, 0)
    assert.equal(published, 1)
  } finally { await rm(root, { recursive: true }) }
})

test('an agent whose identity was removed can still have its failure marked read', async () => {
  const agent = { agentUserId: randomUUID(), sessionId: randomUUID(), status: 'error', agentStatusSeen: 0 }
  const api = createPhoneTaskApi({ store: { save: async () => {} }, findSession: () => agent, publish: () => {},
    verifyAgent: async () => { throw Object.assign(new Error('The agent does not belong to this phone'), { code: 'not_granted' }) } })
  assert.deepEqual(await api('sessions.markSessionSeen', [agent.sessionId]), { value: null })
  assert.equal(agent.agentStatusSeen, 1)
})

test('only the authoritative refusal stops recovery; a save failure remains uncertain and replay keeps one job', async () => {
  const store = { state: { jobs: {} }, save: async () => { if (!saved) throw new Error('save still unavailable') } }
  const agent = { sessionId: randomUUID(), agentUserId: randomUUID() }
  let saved = false
  const api = createPhoneTaskApi({ ownerId: randomUUID(), store, findSession: () => agent, verifyAgent: async () => {},
    admit: async input => {
      store.state.jobs[input.id] ??= input
      if (!saved) throw Object.assign(new Error('permission denied while saving'), { code: 'not_granted' })
    },
  })
  await assert.rejects(api('sessionTimeline.sessionSend', [{ conversationId: agent.sessionId, text: '' }], randomUUID()), { admission: 'rejected' })
  const input = { conversationId: agent.sessionId, text: 'keep the same input', clientRequestId: randomUUID() }
  await assert.rejects(api('sessionTimeline.sessionSend', [input], randomUUID()), error => error.admission === undefined && error.code === 'not_granted')
  saved = true
  const reply = await api('sessionTimeline.sessionSend', [input], randomUUID())
  assert.equal(reply.value.admission, 'accepted')
  assert.equal(Object.keys(store.state.jobs).length, 1)
  assert.equal(store.state.jobs[reply.value.messageId].prompt, input.text)
})

test('a lost admission ACK retains custody after permission revocation and a duplicate joins the pending admission', async () => {
  const store = { state: { jobs: {} }, save: async () => {} }
  const agent = { sessionId: randomUUID(), agentUserId: randomUUID() }
  let finishVerification, denied = false, verifications = 0, admissions = 0
  const api = createPhoneTaskApi({ ownerId: randomUUID(), store, findSession: () => agent,
    verifyAgent: async () => {
      verifications++
      if (denied) throw Object.assign(new Error('permission revoked'), { admission: 'rejected' })
      await new Promise(resolve => { finishVerification = resolve })
    },
    admit: async input => { admissions++; store.state.jobs[input.id] = input },
  })
  const input = { conversationId: agent.sessionId, text: 'keep custody', clientRequestId: randomUUID() }
  const first = api('sessionTimeline.sessionSend', [input], randomUUID())
  denied = true
  const duplicate = api('sessionTimeline.sessionSend', [input], randomUUID())
  finishVerification()
  const accepted = await first
  assert.deepEqual(await duplicate, accepted)
  assert.deepEqual(await api('sessionTimeline.sessionSend', [input], randomUUID()), accepted)
  assert.equal(verifications, 1)
  assert.equal(admissions, 1)
  assert.equal(Object.keys(store.state.jobs).length, 1)
  await assert.rejects(api('sessionTimeline.sessionSend', [{ ...input, text: 'different input' }], randomUUID()), { admission: 'uncertain' })
  await assert.rejects(api('sessionTimeline.sessionSend', [{ ...input, clientRequestId: randomUUID() }], randomUUID()), { admission: 'rejected' })
})

test('an insert is admitted and stops the running turn, so it goes next: the phone agent takes nothing mid-reply', async () => {
  const agent = { sessionId: randomUUID(), agentUserId: randomUUID() }
  const store = { state: { jobs: { running: { id: 'running', agentUserId: agent.agentUserId, status: 'running', createdAt: new Date(0).toISOString() } } }, save: async () => {} }
  let admissions = 0
  const interrupted = []
  const api = createPhoneTaskApi({ ownerId: randomUUID(), store, findSession: () => agent, verifyAgent: async () => {},
    admit: async input => { admissions++; store.state.jobs[input.id] = { ...input, status: 'queued', createdAt: new Date(1).toISOString() } },
    interrupt: async target => { interrupted.push(target) }, publish: () => {} })
  const input = { conversationId: agent.sessionId, text: 'steer now', steerIfBusy: true, clientRequestId: randomUUID() }
  const result = await api('sessionTimeline.sessionSend', [input], randomUUID())
  assert.equal(result.value.accepted, true)
  assert.equal(admissions, 1)
  assert.deepEqual(interrupted, [agent])
  assert.equal(store.state.jobs[result.value.messageId].status, 'queued')
  // A retry of the same input confirms custody and stops nothing more.
  assert.deepEqual(await api('sessionTimeline.sessionSend', [input], randomUUID()), result)
  assert.deepEqual(interrupted, [agent])
})

for (const text of ['/compact', '/clear', ' /compact keep the plan']) {
  test(`refuses ${text.trim()} before custody and leaves the running turn alone`, async () => {
    const agent = { sessionId: randomUUID(), agentUserId: randomUUID() }
    const store = { state: { jobs: { running: { id: 'running', agentUserId: agent.agentUserId, status: 'running', createdAt: new Date(0).toISOString() } } }, save: async () => {} }
    const calls = []
    const api = createPhoneTaskApi({ ownerId: randomUUID(), store, findSession: () => agent, verifyAgent: async () => {},
      admit: async input => { calls.push('admit'); store.state.jobs[input.id] = { ...input, status: 'queued', createdAt: new Date(1).toISOString() } },
      interrupt: async () => { calls.push('interrupt') }, publish: () => {} })
    await assert.rejects(api('sessionTimeline.sessionSend', [{ conversationId: agent.sessionId, text, steerIfBusy: true, clientRequestId: randomUUID() }], randomUUID()),
      { admission: 'rejected', code: 'unsupported' })
    assert.deepEqual(calls, [])
    assert.deepEqual(Object.keys(store.state.jobs), ['running'])
  })
}

test('changes the model while a job is queued and returns the persisted selection', async () => {
  const agent = { sessionId: randomUUID(), agentUserId: randomUUID(), modelId: 'old', status: 'idle' }
  const calls = []
  const store = {
    state: { jobs: { queued: { agentUserId: agent.agentUserId, status: 'queued' } } },
    save: async () => { calls.push(['save', agent.modelId]) },
  }
  const api = createPhoneTaskApi({
    ownerId: randomUUID(),
    store,
    findSession: id => { assert.equal(id, agent.sessionId); return agent },
    verifyAgent: async id => { assert.equal(id, agent.agentUserId) },
    models: {
      resolve: async id => { calls.push(['resolve', id]); return 'next' },
      catalog: async () => [{ id: 'next', display_name: 'Next model' }],
    },
    publish: () => { calls.push(['publish', agent.modelId]) },
  })
  const setModel = model => api('sessionTimeline.sessionSetOption', [{ conversationId: agent.sessionId, dimension: 'model', value: model }])
  const result = await setModel('next')
  // Catalog ids as they are, the same id the setter takes: the composer switches them in place.
  assert.equal(result.value.model.selected, 'next')
  assert.deepEqual(result.value.model.available, [{ id: 'next', name: 'Next model' }])
  assert.deepEqual(calls, [['resolve', 'platform:next'], ['save', 'next'], ['publish', 'next']])
})
