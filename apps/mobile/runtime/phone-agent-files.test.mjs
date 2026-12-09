import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { openPhoneAgentStore } from './phone-agent-store.mjs'
import { receivePhoneArtifact, phoneFileSender, phoneFileTools, registerArtifact } from './phone-agent-files.mjs'
import { createPhoneChatAccess } from './phone-agent-chat.mjs'
import { phoneCommunicationTools } from './phone-agent-tools.mjs'
import { drawImagePreviews } from '../../../packages/core/src/cloud/attachmentsApi.ts'

// Native preview decoding is a separate mobile integration; the optional drawer reports its fixture refusal.
const previewOutsideFixture = new Error('native preview rendering is outside this file test')
drawImagePreviews({ draw: () => Promise.reject(previewOutsideFixture), warn: error => assert.equal(error, previewOutsideFixture) })

const ownerId = '68a158dd-1832-4671-ac02-ebde330d3d7a'
const agent = { agentUserId: '558fcc98-9d61-4054-8a18-900d969b1849', sessionId: '13226587-813a-4e58-a023-dc419aeab890' }
const chatId = 'a540c592-971b-4bcf-89c3-944484a14640'
const proof = { permissions: ['READ_MEDIA_IMAGES'], mediaRefs: [{ kind: 'image', id: '10', version: 'v1' }] }
const bytes = Buffer.from('phone media bytes must not become model text')
const chunk = { phone_file_chunk: { offset: 0, total_size: bytes.length, version: 'v1', name: 'image.jpg', mime_type: 'image/jpeg', data_base64: bytes.toString('base64'), eof: true } }
const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
const placedId = '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e'
/** message_send's file_path, as the phone's message_send runs it. */
const sender = (fx, authorize, emit = () => undefined) => {
  const send = phoneFileSender({ access: createPhoneChatAccess({ agent, cloud: fx.cloud, store: fx.store }), agent, job: fx.job, cloud: fx.cloud, store: fx.store, authorize, emit })
  return { execute: (_callId, args) => send(args) }
}
const route = (url) => url.endsWith('/place') ? 'place' : url.endsWith('/share') ? 'share' : url.includes('/put') ? 'bytes' : null

async function fixture({ maxBytes = 1024 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'gugu-phone-file-'))
  const store = await openPhoneAgentStore(root, ownerId)
  const job = { id: 'd6857196-44c1-49c0-b265-e18de6ea3f51', usedGroups: ['photos'], permissionRequirements: [proof] }
  const artifact = await receivePhoneArtifact({ first: { ...chunk, pictures: [{ mimeType: 'image/jpeg', data: 'private-thumbnail-bytes' }] }, args: { id: '10' }, read: async () => { throw new Error('one chunk is complete') }, agent, job, signal: new AbortController().signal, store, root, group: 'photos' })
  const requests = []
  const cloud = {
    rpc: async (_schema, name) => name === 'list_member_ids' ? [{ user_id: agent.agentUserId }, { user_id: ownerId }] : [{ kind: 'dm', group_prompt: null }],
    attachmentEndpoint: async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'private-token', fetch: async (url, options) => {
      requests.push([String(url), options])
      if (String(url).endsWith('/attachments/upload')) return json({ staging_key: 'staged', url: 'https://storage.invalid/put', fields: {}, max_bytes: maxBytes })
      if (String(url).includes('/put')) return new Response('', { status: 200 })
      if (String(url).endsWith('/attachments/place')) return json({ item: { id: placedId, chat_id: JSON.parse(options.body).chat_id, filename: JSON.parse(options.body).file_name } })
      // A send of its files, answered in order as the attachments service does.
      if (String(url).endsWith('/attachments/share')) return json({ messages: JSON.parse(options.body).files.map((file) => ({ id: file.message_id, file_item_id: file.item_id })) })
      throw new Error('unexpected endpoint')
    } }),
  }
  return { root, store, job, artifact, cloud, requests, async close() { await rm(root, { recursive: true }) } }
}

test('native chunks become an owner-scoped complete artifact and private permission proof never reaches Pi text', async () => {
  const fx = await fixture()
  try {
    assert.equal(JSON.stringify(fx.artifact).includes(bytes.toString('base64')), false)
    assert.equal(JSON.stringify(fx.artifact.data).includes('READ_MEDIA_IMAGES'), false)
    assert.deepEqual(fx.artifact.content.map((block) => block.type), ['text'])
    assert.equal(JSON.stringify(fx.artifact).includes('private-thumbnail-bytes'), false)
    const stored = fx.store.state.artifacts[fx.artifact.data.artifact_id]
    assert.deepEqual(stored.permissionRequirements, [proof])
    assert.deepEqual(stored.groups, ['photos'])
    assert.equal(stored.agentUserId, agent.agentUserId)
  } finally { await fx.close() }
})

test('phone Agent reactions are scoped durable intents and never fall back to chat sends', async t => {
  const fx = await fixture()
  t.after(() => rm(fx.root, { recursive: true, force: true }))
  fx.job.startedAt = '2026-12-08T13:18:00.000Z'
  const writes = []
  const operations = new Map()
  const target = 'msg:43434343-4343-4343-8343-434343434343'
  let present = false
  let allowed = true
  fx.cloud.rpc = async (_schema, name, args) => {
    assert.equal(name, 'set_agent_reaction_as')
    assert.equal(args.p_agent_user_id, agent.agentUserId)
    assert.equal(args.p_chat_id, chatId)
    assert.equal(args.p_message_id, target.slice(4))
    assert.equal(args.p_started_at, fx.job.startedAt)
    writes.push(args)
    const old = operations.get(args.p_request_id)
    if (old) return { ...old, replayed: true }
    const receipt = { requested_on: args.p_on, changed: present !== args.p_on, replayed: false }
    operations.set(args.p_request_id, receipt)
    present = args.p_on
    if (writes.length === 1) throw new Error('Connection lost after canonical commit')
    return receipt
  }
  const newRuntime = () => phoneCommunicationTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store,
    emit: () => assert.fail('reaction must not emit a chat-send event'),
    authorize: async () => { if (!allowed) throw new Error('current device grant ended') } }).find(tool => tool.name === 'message_react')
  const react = (id, fields) => newRuntime().execute(id, { chat_id: chatId, reaction_to: target, emoji: '👌', ...fields })
  await assert.rejects(react('reaction-a', { on: true }), /lost after canonical commit/)
  assert.equal(writes.length, 1)
  assert.equal(present, true)
  assert.equal((await react('reaction-b', { on: false })).details.changed, true)
  assert.equal((await react('reaction-a', { on: true })).details.replayed, true)
  assert.deepEqual(writes[0], writes[2])
  assert.equal(present, false)
  await assert.rejects(react('wrong-target', { on: true, reaction_to: '#12' }), /full msg:/)
  await assert.rejects(react('bad-emoji', { on: true, emoji: '🦄' }), /supported/)
  allowed = false
  await assert.rejects(react('after-revoke', { on: true }), /grant ended/)
  assert.equal(writes.length, 3)
  assert.equal(fx.requests.length, 0)
})

test('retired built-in sticker requests cannot fall back to a phone send', async t => {
  const fx = await fixture()
  t.after(() => rm(fx.root, { recursive: true, force: true }))
  const tools = phoneCommunicationTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store,
    emit: () => {}, authorize: async () => { assert.fail('Retired arguments must be rejected before any write') } })
  assert.equal(tools.find(tool => tool.name === 'sticker_catalog').parameters.additionalProperties, false)
  const send = tools.find(tool => tool.name === 'message_send')
  for (const sticker_format of ['image', 'marker']) {
    await assert.rejects(send.execute('retired', { chat_id: chatId, sticker_id: 'retired:like', sticker_format,
      text: 'Do not send' }), /no longer available/)
  }
  assert.equal(fx.requests.length, 0)
})

test('phone Agent sends only its current owner’s unique saved name through the ordinary group attachment flow', async t => {
  const fx = await fixture()
  t.after(fx.close)
  const deviceId = '558fcc98-9d61-4054-8a18-900d969b1822'
  const ownerAgent = { ...agent, ownerId, deviceId }
  fx.store.state.agents[agent.agentUserId] = ownerAgent
  let profile = { id: agent.agentUserId, type: 'agent', owner_user_id: ownerId, device_id: deviceId }
  fx.cloud.identity = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile }) }) }) }) }
  const rpc = fx.cloud.rpc
  const id = '22456789-abcd-4567-8765-123456789abc'
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII='
  const privateUrl = 'https://private-gallery.invalid/image'
  const items = [{ id, name: 'Cat', thumbnail_b64: png, private_url: privateUrl }]
  const readOps = []
  fx.cloud.rpc = async (schema, op, args) => {
    if (op === 'chat_facts') return [{ kind: 'group', group_prompt: null }]
    if (schema !== 'identity') return rpc(schema, op, args)
    readOps.push(op)
    if (op === 'list_my_sticker_page') return { items, next: null }
    assert.equal(op, 'read_my_sticker')
    assert.deepEqual(args, { p_id: id })
    return { id, name: 'Cat', picture_type: 'image/png', picture_b64: png, private_url: privateUrl }
  }
  const tools = phoneCommunicationTools({ agent: ownerAgent, job: fx.job, cloud: fx.cloud, store: fx.store, deviceId,
    emit: () => {}, authorize: async () => {} })
  const run = (name, callId, args) => tools.find(tool => tool.name === name).execute(callId, args)
  assert.deepEqual((await run('sticker_catalog', 'list', {})).details, { names: ['Cat'], more: false })
  const sent = await run('message_send', 'image', { chat_id: chatId, sticker_name: 'Cat', text: 'Look' })
  assert.equal(sent.details.file, `gugu-file://${placedId}`)
  for (const value of [id, png, privateUrl]) assert(!JSON.stringify(sent).includes(value))
  const place = fx.requests.find(([url]) => route(url) === 'place')
  assert.equal(JSON.parse(place[1].body).folder, '附件')
  const share = fx.requests.find(([url]) => route(url) === 'share')
  assert.equal(JSON.parse(share[1].body).files[0].sender_user_id, agent.agentUserId)
  items.push({ id: '33456789-abcd-4567-8765-123456789abc', name: 'Cat' })
  await assert.rejects(run('message_send', 'dup', { chat_id: chatId, sticker_name: 'Cat' }), /Multiple stickers/)
  const before = readOps.length
  await assert.rejects(run('sticker_catalog', 'choose-owner', { owner_id: 'b' }), /only a name search/)
  profile = { ...profile, owner_user_id: 'other-owner' }
  await assert.rejects(run('sticker_catalog', 'foreign', {}), /not bound/)
  await assert.rejects(run('message_send', 'foreign-image', { chat_id: chatId, sticker_name: 'Cat' }), /not bound/)
  delete fx.store.state.agents[agent.agentUserId]
  await assert.rejects(run('sticker_catalog', 'stale', {}), /not bound/)
  assert.equal(readOps.length, before)
  assert.equal(fx.requests.filter(([url]) => route(url) === 'share').length, 1)
})

test('phone Agent reuse consumes the authorized message RPC receipt, not files or private gallery paths', async t => {
  const fx = await fixture()
  t.after(() => rm(fx.root, { recursive: true, force: true }))
  const ref = '43434343-4343-4343-8343-434343434343'
  const rpc = fx.cloud.rpc
  const writes = []
  let allow = true
  let kind = 'group'
  fx.cloud.rpc = async (schema, name, args) => {
    if (name === 'chat_facts') return [{ kind, group_prompt: null }]
    if (name === 'messages_by_id_as') return [{ id: ref, chat_id: chatId, thread_root_id: null }]
    if (name === 'sticker_reshare_as') {
      if (!allow) throw new Error('image is no longer shared')
      writes.push(args)
      return [{ id: args.p_message_id, file_item_id: placedId }]
    }
    return rpc(schema, name, args)
  }
  const tool = phoneCommunicationTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store,
    emit: () => {}, authorize: async () => {} }).find(item => item.name === 'message_send')
  const args = { chat_id: chatId, reuse_sticker_from: `msg:${ref}`, text: 'Same room', to_user_ids: [`user:${ownerId}`] }
  const delivered = async () => JSON.parse((await tool.execute('reshare-intent', args)).content[0].text)
  const first = await delivered()
  assert.equal(first.file, `gugu-file://${placedId}`)
  assert.equal(writes[0].p_source_message_id, ref)
  assert.equal(writes[0].p_sender_user_id, agent.agentUserId)
  assert.equal(writes[0].p_chat_id, chatId)
  assert.deepEqual(writes[0].p_to_user_ids, [ownerId])
  assert.equal((await delivered()).message_id, first.message_id)
  await assert.rejects(tool.execute('reshare-intent', { ...args, text: 'changed caption' }), /different intent/)
  await assert.rejects(tool.execute('conflicting-source', { ...args, file_path: 'untrusted' }), /main-timeline reply/)
  kind = 'dm'
  await assert.rejects(tool.execute('ordinary-dm', args), /same ordinary group/)
  assert.equal(writes.length, 2)
  kind = 'group'
  allow = false
  await assert.rejects(delivered(), /no longer shared/)
  assert.equal(fx.requests.length, 0)
})

test('a file is put in the attachments folder (agent sender), then sent by reference under a stable message id', async () => {
  const fx = await fixture()
  const checked = []
  try {
    const tool = sender(fx, async (groups, artifact) => { checked.push([groups, artifact.permissionRequirements]) })
    const args = { chat_id: chatId, file_path: fx.artifact.data.file_path, to_user_ids: [`user:${ownerId}`] }
    const sent = await tool.execute('first', args)
    await tool.execute('retry', args)
    const permit = JSON.parse(fx.requests.find(([url]) => url.endsWith('/upload'))[1].body)
    assert.deepEqual({ size_bytes: permit.size_bytes, as: permit.as, chat_id: permit.chat_id }, { size_bytes: bytes.length, as: agent.agentUserId, chat_id: chatId })
    assert.match(permit.request_id, /^[0-9a-f-]{36}$/i)
    const upload = fx.requests.find(([url]) => url.includes('/put'))[1].body.get('file')
    assert.deepEqual(Buffer.from(await upload.arrayBuffer()), bytes)
    // The desktop's placement (file_put's): into 附件 unless folder says otherwise; then the message names that file.
    const place = JSON.parse(fx.requests.find(([url]) => url.endsWith('/place'))[1].body)
    assert.deepEqual({ chat_id: place.chat_id, folder: place.folder, as_user_id: place.as_user_id }, { chat_id: chatId, folder: '附件', as_user_id: agent.agentUserId })
    assert.equal('read_only' in place, false)
    const [share] = JSON.parse(fx.requests.find(([url]) => url.endsWith('/share'))[1].body).files
    assert.deepEqual({ item_id: share.item_id, sender_user_id: share.sender_user_id }, { item_id: placedId, sender_user_id: agent.agentUserId })
    assert.deepEqual(fx.requests.map(([url]) => route(url)).filter(Boolean), ['bytes', 'place', 'share'])
    assert.equal(sent.details.message_id, `msg:${share.message_id}`)
    assert.equal(sent.details.file, `gugu-file://${placedId}`)
    assert.equal(checked.length >= 2, true)
    assert.deepEqual(checked[0][1], [proof])
    assert.equal(fx.requests.some(([url]) => url.endsWith('/commit')), false)
  } finally { await fx.close() }
})

test('file sending with folder or read_only places it so', async () => {
  const fx = await fixture()
  try {
    await sender(fx, async () => undefined).execute('frozen', { chat_id: chatId, file_path: fx.artifact.data.file_path, folder: '照片/12月', read_only: true })
    const place = JSON.parse(fx.requests.find(([url]) => url.endsWith('/place'))[1].body)
    assert.deepEqual({ folder: place.folder, read_only: place.read_only }, { folder: '照片/12月', read_only: true })
  } finally { await fx.close() }
})

test('a retry after a refused send names the file already placed: no second placement, one event', async () => {
  const fx = await fixture()
  try {
    const endpoint = await fx.cloud.attachmentEndpoint()
    let refused = 0
    fx.cloud.attachmentEndpoint = async () => ({ ...endpoint, fetch: async (url, options) => {
      if (String(url).endsWith('/attachments/share') && refused === 0) {
        refused++
        return new Response(JSON.stringify({ error: 'fixture share refusal' }), { status: 403, headers: { 'Content-Type': 'application/json' } })
      }
      return endpoint.fetch(url, options)
    } })
    const events = []
    const tool = sender(fx, async () => undefined, event => events.push(event))
    const args = { chat_id: chatId, file_path: fx.artifact.data.file_path }
    await assert.rejects(tool.execute('first', args), /fixture share refusal|403/)
    const [entry] = Object.values(fx.store.state.fileOutbox)
    assert.equal(entry.status, 'placed')
    const sent = await tool.execute('retry', args)
    assert.equal(sent.details.message_id, `msg:${entry.id}`)
    assert.equal(entry.status, 'sent')
    assert.equal(fx.requests.filter(([url]) => url.endsWith('/place')).length, 1)
    assert.equal(events.length, 1)
    assert.equal(events[0].messageId, entry.id)
    assert.deepEqual(fx.job.sent, [entry.id])
  } finally { await fx.close() }
})

test('download_file takes one file or message link; anything else queries nothing', async () => {
  const fx = await fixture()
  try {
    const tool = phoneFileTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store, env: {}, authorize: async () => undefined, emit: () => undefined })
      .find(item => item.name === 'download_file')
    assert.deepEqual(tool.parameters.required, ['file'])
    assert.deepEqual(Object.keys(tool.parameters.properties), ['file'])
    await assert.rejects(tool.execute('empty', {}), /file must be a gugu-file:\/\/<item_id> or gugu-chat:\/\/<chat_id>\/<message_id> link/)
    await assert.rejects(tool.execute('bare id', { file: '4f6dac4f-a3f2-48da-9876-d3a4567d8b64' }), /file must be a gugu-file:\/\/<item_id> or gugu-chat:\/\/<chat_id>\/<message_id> link/)
    assert.deepEqual(fx.requests, [])
  } finally { await fx.close() }
})

test('unregistered paths, changed bytes and permission revocation before commit cannot send a file', async () => {
  const fx = await fixture()
  try {
    let checks = 0
    const send = sender(fx, async () => { if (++checks > 1) throw Object.assign(new Error('photo permission revoked'), { code: 'os_permission' }) })
    await assert.rejects(send.execute('unknown', { chat_id: chatId, file_path: '/etc/hosts' }), /registered/)
    await assert.rejects(send.execute('revoked', { chat_id: chatId, file_path: fx.artifact.data.file_path }), /permission revoked/)
    assert.equal(fx.requests.some(([url]) => url.endsWith('/place') || url.endsWith('/share')), false)
    await writeFile(fx.artifact.data.file_path, Buffer.alloc(bytes.length, 0))
    await assert.rejects(send.execute('modified', { chat_id: chatId, file_path: fx.artifact.data.file_path }), /content changed/)
  } finally { await fx.close() }
})

// A link is the file as it is now — an old link's ?v= too — read as the agent: its link for people, and the stamp file_put
// hands back; a read-only file hands no stamp, and says how to work on a copy.
test('download_file reads the folder file as the agent, an old ?v= link as that file; a read-only file gives no stamp', async () => {
  const fx = await fixture()
  const id = '4f6dac4f-a3f2-48da-9876-d3a4567d8b64', stamp = '2026-12-02T08:00:00.000001+00:00'
  try {
    let readOnly = false
    fx.cloud.rpc = async (_schema, name, args) => {
      assert.deepEqual([name, args], ['workspace_get_as', { p_item_id: id, p_as_user_id: agent.agentUserId }])
      return [{ id, chat_id: chatId, kind: 'file', filename: 'private.bin', read_only: readOnly }]
    }
    const endpoint = await fx.cloud.attachmentEndpoint()
    const revision = { status: 'ready', source: 'managed-object', item_id: id, file_name: 'private.bin', content_type: 'application/octet-stream', size_bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'), updated_at: stamp }
    fx.cloud.attachmentEndpoint = async () => ({ ...endpoint, fetch: async (url, init) => {
      fx.requests.push([String(url), init])
      if (String(url).endsWith('/file-resolve')) { assert.deepEqual(JSON.parse(init.body), { ref: { item_id: id }, as: agent.agentUserId }); return json(revision) }
      if (String(url).endsWith('/file-download')) { assert.equal(JSON.parse(init.body).as, agent.agentUserId); return json({ ...revision, download_id: 'download', url: 'https://storage.invalid/original' }) }
      assert.equal(String(url), 'https://storage.invalid/original'); return new Response(bytes)
    } })
    const tool = phoneFileTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store, authorize: async () => undefined, emit: () => undefined }).find(item => item.name === 'download_file')
    const saved = (await tool.execute('old link', { file: `gugu-file://${id}?v=3` })).details
    assert.deepEqual(await readFile(saved.file_path), bytes)
    assert.equal(saved.file, `gugu-file://${id}`)
    assert.equal(saved.stamp, stamp)
    assert.match(saved.next, /file_put \{file: "gugu-file:\/\/[^"]+", stamp: "/)
    readOnly = true
    const frozen = (await tool.execute('read-only', { file: `gugu-file://${id}` })).details
    assert.equal(frozen.file, `gugu-file://${id}`)
    assert.equal('stamp' in frozen, false)
    assert.match(frozen.next, /read-only: nobody can change it\. To work on it, download it \(download_file\), then file_put your copy as a new file/)
  } finally { await fx.close() }
})

// A text document holds no object: it is read through the same resolver as any file, its text inline in the attachments
// function's answer (nothing signed, no storage, no file service call here), and the stamp is that answer's.
test('download_file reads a text document through the resolver: its inline text, with the answer\'s stamp', async () => {
  const fx = await fixture()
  const id = '9b0f3c1e-5d2a-4c7b-8e61-2f4a6d8c0b13', stamp = '2026-12-03T10:00:00.123456+00:00'
  const text = '# brief, as it is now\n'
  const answer = { status: 'ready', source: 'live-document', item_id: id, chat_id: chatId, file_name: 'brief.md', content_type: 'text/markdown',
    size_bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'), updated_at: stamp }
  try {
    fx.cloud.rpc = async (_schema, name, args) => {
      assert.deepEqual([name, args], ['workspace_get_as', { p_item_id: id, p_as_user_id: agent.agentUserId }])
      return [{ id, chat_id: chatId, kind: 'document', filename: 'brief.md', read_only: false }]
    }
    const endpoint = await fx.cloud.attachmentEndpoint()
    const routes = []
    fx.cloud.attachmentEndpoint = async () => ({ ...endpoint, fetch: async (url, init) => {
      routes.push(String(url).split('/').at(-1))
      if (String(url).endsWith('/file-resolve')) { assert.deepEqual(JSON.parse(init.body), { ref: { item_id: id }, as: agent.agentUserId }); return json(answer) }
      if (String(url).endsWith('/file-download')) { assert.equal(JSON.parse(init.body).as, agent.agentUserId); return json({ ...answer, text }) }
      throw new Error(`a text document is read from its answer, not ${url}`)
    } })
    const tool = phoneFileTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store, authorize: async () => undefined, emit: () => undefined }).find(item => item.name === 'download_file')
    const saved = (await tool.execute('document', { file: `gugu-file://${id}` })).details
    assert.equal(await readFile(saved.file_path, 'utf8'), text)
    assert.deepEqual(routes, ['file-resolve', 'file-download'])
    assert.equal(saved.file, `gugu-file://${id}`)
    assert.equal(saved.stamp, stamp)
  } finally { await fx.close() }
})

test('task text reads only its registered intact artifact, with explicit Unicode pagination and permission proof', async () => {
  const fx = await fixture()
  try {
    const text = '手机😀任务附件\n第二行内容'
    const bytes = Buffer.from(text)
    const path = join(fx.root, 'task-upload.txt')
    await writeFile(path, bytes)
    const registered = await registerArtifact({ store: fx.store, agent, groups: ['photos'], file: { file_path: path, name: 'task-upload.txt', mime_type: 'text/plain', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), permissionRequirements: [proof] } })
    const checked = []
    const read = phoneFileTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store, authorize: async (groups, file) => { checked.push([groups, file.permissionRequirements]) }, emit: () => undefined }).find((tool) => tool.name === 'phone_file_read')
    const first = (await read.execute('first', { file_path: registered.file_path, limit: 4 })).details
    const next = (await read.execute('next', { file_path: registered.file_path, offset: first.next_offset, limit: 32768 })).details
    assert.equal(first.text, '手机😀任')
    assert.equal(first.eof, false)
    assert.equal(first.text + next.text, text)
    assert.equal(next.eof, true)
    assert.equal(next.total_chars, Array.from(text).length)
    assert.ok(checked.length >= 4)
    assert.deepEqual(checked[0][1], [proof])
    assert.deepEqual(fx.job.permissionRequirements, [proof])
    const list = phoneFileTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store, authorize: async () => undefined, emit: () => undefined }).find((tool) => tool.name === 'phone_file_list')
    const directory = registered.file_path.slice(0, registered.file_path.lastIndexOf('/'))
    const listing = (await list.execute('registered-folder', { folder_path: directory })).details
    assert.ok(listing.files.some((entry) => entry.file_path === registered.file_path))
    assert.equal((await list.execute('unregistered-folder', { folder_path: '/etc' })).details.files.length, 0)
    await assert.rejects(read.execute('arbitrary', { file_path: '/etc/hosts' }), { code: 'not_granted' })
    await assert.rejects(read.execute('binary', { file_path: fx.artifact.data.file_path }), { code: 'unsupported' })
    await writeFile(path, Buffer.alloc(bytes.length, 65))
    await assert.rejects(read.execute('changed', { file_path: registered.file_path }), { code: 'file_changed' })
  } finally { await fx.close() }
})

test('text permission revoked during a file read prevents returning the private page', async () => {
  const fx = await fixture()
  try {
    const path = join(fx.root, 'private.txt')
    const bytes = Buffer.from('private-text-must-not-be-delivered')
    await writeFile(path, bytes)
    const registered = await registerArtifact({ store: fx.store, agent, groups: ['photos'], file: { file_path: path, name: 'private.txt', mime_type: 'text/plain', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), permissionRequirements: [proof] } })
    let checks = 0
    const read = phoneFileTools({ agent, job: fx.job, cloud: fx.cloud, store: fx.store, authorize: async () => { if (++checks > 1) throw Object.assign(new Error('photo permission revoked during read'), { code: 'os_permission' }) }, emit: () => undefined }).find((tool) => tool.name === 'phone_file_read')
    await assert.rejects(read.execute('revoked', { file_path: registered.file_path }), { code: 'os_permission' })
    assert.equal(checks, 2)
  } finally { await fx.close() }
})
