import { test } from 'node:test'
import { IN_FILTER_CHUNK } from '../../../packages/core/src/shared/inChunks.ts'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, mkdir, writeFile, appendFile, rename, utimes, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { REQUEST_CONCURRENCY } from '../../../packages/core/src/shared/mapWithConcurrency.ts'
import { startPhoneAgentHost } from './phone-agent-host.mjs'
import { runTurn } from './pi-session.mjs'
import { admitPhoneJob, openPhoneAgentStore } from './phone-agent-store.mjs'
import { createPhoneTimelineRuntime } from './phone-agent-timeline.mjs'
import { bindAgentEntry, createAgentEntry } from './agent-entry.mjs'
import { createPhoneProvisioner } from './phone-agent-provision.mjs'
import { createPhoneActionRuntime } from './phone-actions.mjs'
import { PHONE_GUIDE_RULE } from './phone-guides.mjs'

const ownerId = '68a158dd-1832-4671-ac02-ebde330d3d7a'
const installId = '22a953e8-e021-4789-9fc9-e41ecb37295b'
const deviceId = `phone-${installId}-${ownerId}`
const agentId = '558fcc98-9d61-4054-8a18-900d969b1849'
const chatId = 'a540c592-971b-4bcf-89c3-944484a14640'
const groupId = '0c44ad9d-8fed-4285-ab8c-469c91101cf6'
const inboxJob = (journal, messageId) => Object.values(journal.jobs).find(job => job.agentUserId === agentId && job.route?.kind === 'chat' && job.route.sourceMessageId === messageId)

function fakeCloud(readAgents = data => ({ data, error: null })) {
  const commands = []
  const calls = []
  const messages = []
  const notices = []
  const inboxRows = [], delivered = []
  const history = []
  const devices = []
  const users = [{ id: agentId, type: 'agent', owner_user_id: ownerId, device_id: deviceId, display_name: '手机智能体', desired_status: 'online' }, { id: ownerId, type: 'human', display_name: '主人' }]
  let provision
  const identity = {
    rpc: async (name, args) => {
      calls.push([name, args])
      if (name === 'register_gugu_device') {
        const row = { ...structuredClone(args.p_device), user_id: ownerId, status: 'online', last_seen_at: new Date().toISOString(), updated_at: new Date().toISOString() }
        calls.push(['upsert_device', row])
        const existing = devices.find((device) => device.device_id === row.device_id)
        if (existing) Object.assign(existing, row)
        else devices.push(structuredClone(row))
        return { data: { device_id: row.device_id, created: !existing }, error: null }
      }
      if (name === 'agents_with_inbox') return { data: args.p_agent_user_ids.map(agent_user_id => ({ agent_user_id })), count: args.p_agent_user_ids.length, error: null }
      if (name === 'fetch_fair_pending_device_commands') return { data: commands.filter((command) => command.status === 'pending'), error: null }
      if (name === 'recheck_device_command_execution') return { data: true, error: null }
      if (name === 'recover_orphaned_device_commands') return { data: 0, error: null }
      return { data: {}, error: null }
    },
    from: (table) => {
      let filters = []
      let patch
      let counted = false
      const result = () => {
        if (table === 'active_users') return readAgents(users.filter((entry) => filters.every(([key, value]) => Array.isArray(value) ? value.includes(entry[key]) : entry[key] === value)))
        if (table === 'gugu_devices') {
          const matching = devices.filter((device) => filters.every(([key, value]) => key === 'capabilities->>runtimes' ? device.capabilities?.runtimes != null : device[key] === value))
          if (patch) { calls.push(['update_device', { patch, filters }]); for (const device of matching) Object.assign(device, patch) }
          if (counted) return { data: null, count: matching.length, error: null }
          return { data: matching, error: null }
        }
        if (table === 'chats') return { data: [{ id: groupId, kind: 'group', status: 'active' }], error: null }
        if (table === 'active_members') return { data: [], error: null }
        if (table === 'agent_provisions') return { data: provision, error: null }
        if (table === 'gugu_device_commands') {
          const matching = commands.filter((command) => filters.every(([key, value]) => command[key] === value))
          if (patch) for (const command of matching) Object.assign(command, patch)
          return { data: matching, error: null }
        }
        throw new Error(`unexpected table ${table}`)
      }
      const query = {
        insert: async (row) => {
          if (table !== 'messages') throw new Error(`unexpected insert into ${table}`)
          if (!notices.some((notice) => notice.id === row.id)) notices.push(structuredClone(row))
          return { data: null, error: null }
        },
        upsert: async (row) => {
          calls.push(['upsert_device', row])
          const existing = devices.find((device) => device.device_id === row.device_id)
          if (existing) Object.assign(existing, structuredClone(row))
          else devices.push(structuredClone(row))
          return { data: null, error: null }
        },
        select: () => query,
        update: (value, options) => { patch = value; counted = options?.count === 'exact'; return query },
        eq: (key, value) => { filters.push([key, value]); return query },
        in: (key, value) => { filters.push([key, value]); return query },
        not: (key, operator, value) => {
          if (operator !== 'is' || value !== null) throw new Error(`unexpected not filter ${key} ${operator}`)
          filters.push([key, 'not null']); return query
        },
        order: () => query,
        single: async () => { const answer = result(); return { ...answer, data: Array.isArray(answer.data) ? answer.data[0] : answer.data } },
        maybeSingle: async () => { const answer = await result(); return { ...answer, data: Array.isArray(answer.data) ? answer.data[0] ?? null : answer.data } },
        then: (success, failure) => Promise.resolve(result()).then(success, failure),
      }
      return query
    },
  }
  const cloud = {
    identity, chat: { from: identity.from }, root: 'https://test.invalid', client: {},
    start: async () => undefined, close: async () => undefined, configure: async () => undefined, token: async () => 'test-token',
    modelAccess: async (body) => {
      calls.push(['model-access', body])
      if (body.action === 'catalog') return { models: [{ id: 'free', display_name: 'Test model', enabled: true, protocols: ['openai-chat-completions'] }] }
      if (body.action === 'issue') return { session_id: randomUUID(), relay_url: 'https://model.invalid/v1', token: 'private-turn-token', model: 'model-alias', protocol: 'openai-chat-completions', expires_at: new Date(Date.now() + 600_000).toISOString() }
      return {}
    },
    rpc: async (schema, name, args) => {
      calls.push([name, args])
      if (name === 'publish_native_conversation_message') return { chat_id: args.p_chat_id, already: false, account_revision: '9007199254740993' }
      if (name === 'start_agent_provision_operation') {
        provision ??= { ...args.p_blueprint.members[0], id: args.p_blueprint.members[0].provision_id, operation_id: args.p_operation_id, member_key: 'single', device_id: deviceId, phase: 'queued', project_path: null, avatar: null, special_focus: null }
        return { id: args.p_operation_id }
      }
      if (name === 'claim_provision_slots') { if (provision.phase !== 'queued') return []; provision.phase = 'preparing'; return [provision] }
      if (name === 'prepare_agent_provision') {
        const commandId = randomUUID()
        provision = { ...provision, phase: 'awaiting_terminal', agent_user_id: agentId, dm_chat_id: chatId, create_command_id: commandId }
        commands.push({ id: commandId, type: 'agent.create', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId, display_name: '手机智能体', agent_type: 'pi', greeting_chat_id: chatId, model: 'platform:free' } })
        return provision
      }
      if (name === 'settle_agent_provision_terminal') { assert.equal(commands.find((command) => command.id === provision.create_command_id).status, 'done'); provision.phase = 'ready'; return provision }
      if (name === 'complete_agent_provision') { assert.equal(provision.phase, 'ready'); provision.phase = 'completed'; return { already: false } }
      if (name === 'pull_agent_inbox_v2') return inboxRows
      // A delivered message stays readable in its chat (a reply reads its source, and its thread, as the agent).
      if (name === 'messages_by_id_as') return [...history, ...delivered].filter((row) => row.chat_id === args.p_chat_id && (args.p_id.startsWith('#') ? `#${row.seq}` === args.p_id : row.id === args.p_id))
      if (name === 'mark_read_on_deliver') { delivered.push(...inboxRows.splice(inboxRows.findIndex((row) => row.id === args.p_message_id), 1)); return {} }
      if (name === 'chat_facts') return [{ kind: 'dm', group_prompt: null, source_chat_id: null }]
      if (name === 'list_member_ids') return [{ user_id: agentId }, { user_id: ownerId }]
      if (name === 'add_group_agent_v2') return { chat_id: args.p_chat_id, status: 'pending_approval' }
      if (name === 'send_message_idempotent') { if (!messages.some((message) => message.p_message_id === args.p_message_id)) messages.push(args); return [{ id: args.p_message_id }] }
      throw new Error(`unexpected ${schema} RPC ${name}`)
    },
  }
  return { cloud, commands, calls, messages, notices, inboxRows, history, devices, users }
}

async function fixture(runTurn, { readAgents, nativeCall = async () => ({ ok: true }), cancelTurn = () => true, actionFactory = async () => ({ tools: () => [], confirmationForMessage: () => null, cancel: async () => undefined }), prepare = async () => undefined, onRpcStart = () => undefined, onSessionReply = () => undefined, onEmit = () => undefined } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'gugu-phone-host-'))
  const previousHome = process.env.GUGU_AGENT_HOME
  process.env.GUGU_AGENT_HOME = root
  const fake = fakeCloud(readAgents)
  const cleanup = async () => {
    if (previousHome === undefined) delete process.env.GUGU_AGENT_HOME
    else process.env.GUGU_AGENT_HOME = previousHome
    await rm(root, { recursive: true })
  }
  const events = []
  const sessionReplies = []
  let authChanged
  let connectivityChanged
  const config = { ownerId, deviceId, installId, supabaseUrl: 'https://test.invalid', supabaseAnonKey: 'public', accessToken: 'private', refreshToken: 'private', grants: { calendar: true, photos: true }, deviceRow: { device_id: deviceId, user_id: ownerId, label: '测试手机', hostname: 'test-phone', platform: 'android', capabilities: { actions: { v: 1, actions: [] } } } }
  await prepare({ root, ...fake, events, authChanged: (...args) => authChanged(...args) })
  const host = await startPhoneAgentHost(config, {
    runTurn, cancelTurn, emit: (event) => { events.push(event); onEmit(event) }, nativeCall,
    cloudFactory: (_config, onSession) => { authChanged = onSession; return fake.cloud },
    actionFactory,
    resolveIdentities: async () => new Map([[ownerId, { displayName: '主人', guguNumber: 1, isAgent: false }], [agentId, { displayName: '手机智能体', guguNumber: 2, isAgent: true }]]),
    rpcFactory: async (handlers) => {
      connectivityChanged = handlers.onConnectivity
      await onRpcStart({ ...handlers, root, events, ...fake })
      return { close: async () => undefined, requester: {
        call: async (_device, _type, body) => {
          if (body.channel === 'agentSession.locate') return { result: { value: { session_ids: body.args[1].session_ids } } }
          sessionReplies.push(body)
          await onSessionReply(body)
          return { result: { value: { recipients: [{ to: `session:${body.args[1].session_ids[0]}`, status: 'delivered', message_id: randomUUID() }] } } }
        },
      } }
    },
  }).catch(async error => { await cleanup(); throw error })
  return { ...fake, root, config, host, events, sessionReplies, authChanged: (...args) => authChanged(...args), connectivityChanged: (connected) => connectivityChanged(connected), async close() { await host.close(); await cleanup() } }
}
const until = async (predicate, events) => {
  const deadline = Date.now() + 5_000
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`expected turn did not settle: ${JSON.stringify(events.filter((event) => ['turn_failed', 'host_log'].includes(event.type)))}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('reconfiguring the same host with recording sync disabled cancels its active directory watch', async () => {
  let watch
  const fx = await fixture(async () => {}, { nativeCall: async (name, _args, signal) => {
    if (name === 'recording_sync.configuration') return { ok: true, data: { enabled: true, ownerId, epoch: 'old', target: 'desktop' } }
    if (name === 'recording_sync.directory_version') { watch = signal; return { ok: true, data: { version: 1 } } }
    return { ok: true, data: { files: [] } }
  } })
  try {
    await fx.host.handle({ type: 'recording_sync_enabled', ownerId, enabled: true })
    await until(() => watch, fx.events)
    assert.equal(watch.aborted, false)
    await fx.host.handle({ type: 'configure', ...fx.config, recordingSyncEnabled: false })
    assert.equal(watch.aborted, true)
  } finally { await fx.close() }
})

test('host start drops file-cache chunks older than an hour and keeps fresh ones', async () => {
  const cache = (root) => join(root, 'hosts', ownerId, 'file-cache')
  const fx = await fixture(async () => ({ status: 'done', text: '' }), { prepare: async ({ root }) => {
    const stale = join(cache(root), `open-${'a'.repeat(64)}`), fresh = join(cache(root), `open-${'b'.repeat(64)}`)
    await mkdir(stale, { recursive: true }); await writeFile(join(stale, '0'), 'x')
    await mkdir(fresh, { recursive: true }); await writeFile(join(fresh, '0'), 'x')
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
    await utimes(stale, old, old)
  } })
  try {
    await until(async () => !(await readdir(cache(fx.root))).includes(`open-${'a'.repeat(64)}`), fx.events)
    assert.deepEqual(await readdir(cache(fx.root)), [`open-${'b'.repeat(64)}`])
  } finally { await fx.close() }
})

test('the owner reads and writes a phone agent’s instructions and its next turn is told them', async () => {
  const prompts = []
  const fx = await fixture(async (_job, { systemPrompt }) => { prompts.push(systemPrompt); return { status: 'done', text: '' } })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: 'first' }], randomUUID())
    await until(() => prompts.length === 1 && !fx.host.state().execution, fx.events)
    const agent = fx.host.state().sessions[0].agentUserId
    // Its turn was told there are none: none are in effect, as on a computer.
    assert.deepEqual(await fx.host.invoke('agents.readInstructions', [agent]), { text: '', hash: '', inEffect: true })
    assert.deepEqual(await fx.host.invoke('agents.instructionFiles', [agent]), { state: 'ready', project: [], global: [] })
    const { hash } = await fx.host.invoke('agents.writeInstructions', [agent, 'Answer in one line.', ''])
    // Edited from a text that is no longer there: refused, with the text that is.
    assert.equal((await fx.host.invoke('agents.writeInstructions', [agent, 'other', ''])).current.text, 'Answer in one line.')
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'second', clientRequestId: randomUUID() }], randomUUID())
    await until(() => prompts.length === 2 && !fx.host.state().execution, fx.events)
    assert.doesNotMatch(prompts[0], /owner_instructions/)
    assert.match(prompts[1], /<owner_instructions>\nAnswer in one line\.\n<\/owner_instructions>/)
    assert.deepEqual(await fx.host.invoke('agents.readInstructions', [agent]), { text: 'Answer in one line.', hash, inEffect: true })
    await assert.rejects(fx.host.invoke('agents.readInstructions', [randomUUID()]), /does not run that agent/)
  } finally { await fx.close() }
})

test('a read phone failure stays an error and the next real failed turn becomes unseen again', async () => {
  const fx = await fixture(async () => ({ status: 'failed', text: '', error: 'controlled turn failure' }))
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: 'first failure' }], randomUUID())
    await until(() => !fx.host.state().execution && fx.host.state().sessions[0]?.lastJobStatus === 'failed', fx.events)
    const summary = async () => (await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions[0]
    assert.equal((await summary()).unseen, true)
    await fx.host.invoke('sessions.markSessionSeen', [created.conversationId])
    assert.equal((await summary()).unseen, false)
    assert.equal((await summary()).status.status, 'error')
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'second failure', clientRequestId: randomUUID() }], randomUUID())
    await until(async () => {
      const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
      return !fx.host.state().execution && Object.values(journal.jobs).length === 2 && Object.values(journal.jobs).every(job => job.status === 'failed')
    }, fx.events)
    assert.equal((await summary()).unseen, true)
    assert.equal((await summary()).status.status, 'error')
    // The bell's feed (sessions.attentionEvents): each failure once, in order, unread as it was written; never rewritten.
    const { title } = await summary()
    const page = await fx.host.invoke('sessions.attentionEvents', [null])
    assert.deepEqual(page.events.map(event => [event.seq, event.session_id, event.status, event.unseen, event.title]),
      [[1, created.conversationId, 'error', true, title], [2, created.conversationId, 'error', true, title]])
    assert.notEqual(page.events[0].event_id, page.events[1].event_id)
    assert.ok(page.events[0].at <= page.events[1].at)
    assert.deepEqual([page.cursor, page.more], [2, false])
    // While it stays in the error, the session's time is that row's: the bell reads its entry by the two being the same.
    assert.equal(Date.parse((await summary()).lastInteractedAt), page.events[1].at)
    assert.deepEqual((await fx.host.invoke('sessions.attentionEvents', [1])).events.map(event => event.seq), [2])
    assert.deepEqual((await fx.host.invoke('sessions.attentionEvents', [2])).events, [])
    await assert.rejects(fx.host.invoke('sessions.attentionEvents', [3]), /attention_cursor_ahead/)
  } finally { await fx.close() }
})

test('the phone session list carries the owner exchange\'s latest words, as the desktop host does', async () => {
  const fx = await fixture(async (command, hooks) => {
    await recordTurn(command, hooks, 'OK')
    return { status: 'done', text: 'OK' }
  })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'hi' }], randomUUID())
    await until(() => fx.host.state().execution === null && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    const { nativeLastMessage } = (await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions[0]
    assert.equal(nativeLastMessage?.text, 'OK')
    assert.equal(nativeLastMessage.activityVersion, 1)
    assert.ok(Number.isFinite(Date.parse(nativeLastMessage.at)))
  } finally { await fx.close() }
})

test('phone startup overlaps reports up to the request limit and retries only the failed agent', async () => {
  const ids = Array.from({ length: REQUEST_CONCURRENCY + 1 }, () => randomUUID())
  const batches = [], pending = []
  let connected = false, failed = false
  const fx = await fixture(async () => assert.fail('no turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context, ids)
      const rpc = context.cloud.identity.rpc
      context.cloud.identity.rpc = async (name, args) => {
        if (name !== 'set_agent_runtime_state') return rpc(name, args)
        const id = args.p_agent_user_id
        await new Promise(resolve => {
          pending.push({ id, resolve })
          if (pending.length === 1) setImmediate(() => {
            const batch = pending.splice(0)
            batches.push({ connected, ids: batch.map(item => item.id) })
            for (const item of batch.reverse()) item.resolve()
          })
        })
        if (id === ids[0] && !failed) {
          failed = true
          return { error: { message: 'test report unavailable' } }
        }
        return rpc(name, args)
      }
    },
    onRpcStart: () => { connected = true },
  })
  try {
    assert.deepEqual(batches, [
      { connected: false, ids: ids.slice(0, REQUEST_CONCURRENCY) },
      { connected: false, ids: ids.slice(REQUEST_CONCURRENCY) },
      { connected: true, ids: [ids[0]] },
    ])
    assert.equal(fx.events.filter(event => event.type === 'host_log' && event.message === 'test report unavailable').length, 1)
    assert.equal(fx.host.state().ready, true)
    assert.deepEqual(inboxCalls(fx), ids)
  } finally { await fx.close() }
})

test('phone presence budget does not rewrite an unchanged agent on a healthy heartbeat', async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'presence budget' }], randomUUID())
    await until(() => fx.host.state().execution === null && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    await fx.host.handle({ type: 'configure', config: fx.config })
    assert.equal(fx.calls.filter(([name]) => name === 'set_agent_runtime_state').at(-1)?.[1].p_agent_status, 'idle')
    assert.deepEqual(fx.calls.filter(([name]) => name === 'set_agent_runtime_state').at(-1)?.[1].p_recent_actions, [])
    const before = fx.calls.filter(([name]) => name === 'set_agent_runtime_state').length
    await fx.host.handle({ type: 'configure', config: fx.config })
    assert.equal(fx.calls.filter(([name]) => name === 'set_agent_runtime_state').length, before)
  } finally { await fx.close() }
})

test('phone presence budget closing an already idle host withdraws capability without a retired runtime-status write', async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  const reports = () => fx.calls.filter(([name]) => name === 'set_agent_runtime_state')
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'close after idle' }], randomUUID())
    await until(() => fx.host.state().execution === null && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    await fx.host.handle({ type: 'configure', config: fx.config })
    assert.equal(reports().at(-1)[1].p_agent_status, 'idle')
    const before = reports().length
    const device = fx.devices.find(row => row.device_id === deviceId)
    const status = device.status
    await fx.host.close()
    assert.equal(fx.host.state().status, 'stopped')
    assert.equal(device.capabilities.host_runtime_capability, 1)
    assert.deepEqual(device.capabilities.runtimes, [])
    assert.equal(device.status, status)
    for (const [, args] of reports()) assert.equal(Object.hasOwn(args, 'p_runtime_status'), false)
    assert.equal(reports().length, before)
  } finally { await fx.close() }
})

for (const fails of [false, true]) test(`phone presence budget joins an in-flight idle write and retries only after failure (fails=${fails})`, async () => {
  let turns = 0, armed = false, held = false
  let beginTurn, finishTurn, beginIdle, finishIdle
  const running = new Promise(resolve => { beginTurn = resolve })
  const turnGate = new Promise(resolve => { finishTurn = resolve })
  const idleStarted = new Promise(resolve => { beginIdle = resolve })
  const idleGate = new Promise(resolve => { finishIdle = resolve })
  const fx = await fixture(async () => {
    if (++turns > 1) { beginTurn(); await turnGate }
    return { status: 'done', text: '' }
  }, { prepare: ({ cloud }) => {
    const rpc = cloud.identity.rpc
    cloud.identity.rpc = async (name, args) => {
      const result = await rpc(name, args)
      if (armed && !held && name === 'set_agent_runtime_state' && args.p_agent_status === 'idle') {
        held = true; beginIdle(); await idleGate
        if (fails) return { data: null, error: { message: 'presence fixture unavailable' } }
      }
      return result
    }
  } })
  const idleWrites = () => fx.calls.filter(([name, args]) => name === 'set_agent_runtime_state' && args.p_agent_status === 'idle').length
  let heartbeat
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'presence setup' }], randomUUID())
    await until(() => fx.host.state().execution === null && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    await fx.host.handle({ type: 'configure', config: fx.config })
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'controlled presence turn', clientRequestId: randomUUID() }], randomUUID())
    await running
    const beforeIdle = idleWrites()
    armed = true; finishTurn()
    await idleStarted
    const deviceWrites = () => fx.calls.filter(([name]) => name === 'upsert_device' || name === 'update_device').length
    const beforeHeartbeat = deviceWrites()
    let complete = false
    heartbeat = fx.host.handle({ type: 'configure', config: fx.config }).then(() => { complete = true })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(deviceWrites(), beforeHeartbeat)
    assert.equal(complete, false, 'the existing idle write is still pending')
    assert.equal(idleWrites() - beforeIdle, 1)
    finishIdle(); await heartbeat
    await fx.host.handle({ type: 'configure', config: fx.config })
    assert.equal(idleWrites() - beforeIdle, fails ? 2 : 1)
  } finally { finishTurn(); finishIdle(); await heartbeat?.catch(() => undefined); await fx.close() }
})

test('phone presence budget coalesces a tool burst and publishes its final action at the next allowed heartbeat', async (t) => {
  let at = Date.now()
  let turns = 0
  let release, began
  const running = new Promise(resolve => { began = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const fx = await fixture(async (_command, hooks) => {
    if (++turns === 1) return { status: 'done', text: '' }
    for (let i = 0; i < 30; i += 1) hooks.emit({ type: 'tool_start', name: `budget_tool_${i}` })
    await new Promise(resolve => setImmediate(resolve))
    began()
    await gate
    return { status: 'done', text: '' }
  })
  const reports = () => fx.calls.filter(([name]) => name === 'set_agent_runtime_state')
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'presence setup' }], randomUUID())
    await until(() => fx.host.state().execution === null && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    await fx.host.handle({ type: 'configure', config: fx.config })
    const before = reports().length
    t.mock.method(Date, 'now', () => at)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'presence burst', clientRequestId: randomUUID() }], randomUUID())
    await running
    assert.equal(reports().length - before, 1)
    at += 30_000
    await fx.host.handle({ type: 'configure', config: fx.config })
    assert.equal(reports().length - before, 2)
    assert.equal(reports().at(-1)[1].p_recent_actions[0], 'budget_tool_29')
  } finally { release(); await fx.close() }
})

test('phone presence budget includes the last tool on idle after a short turn with only two writes', async (t) => {
  let at = Date.now(), turns = 0
  const fx = await fixture(async (_command, hooks) => {
    if (++turns === 1) return { status: 'done', text: '' }
    for (let i = 0; i < 30; i += 1) hooks.emit({ type: 'tool_start', name: `budget_tool_${i}` })
    await new Promise(resolve => setImmediate(resolve))
    at += 9_000
    return { status: 'done', text: '' }
  })
  const reports = () => fx.calls.filter(([name]) => name === 'set_agent_runtime_state')
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'presence setup' }], randomUUID())
    await until(() => fx.host.state().execution === null && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    await fx.host.handle({ type: 'configure', config: fx.config })
    const before = reports().length
    t.mock.method(Date, 'now', () => at)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'short presence turn', clientRequestId: randomUUID() }], randomUUID())
    await until(() => turns === 2 && fx.host.state().execution === null, fx.events)
    await fx.host.handle({ type: 'configure', config: fx.config })
    const turn = reports().slice(before)
    assert.equal(turn.length, 2)
    assert.deepEqual(turn.map(([, args]) => args.p_agent_status), ['working', 'idle'])
    assert.equal(turn.at(-1)[1].p_recent_actions[0], 'budget_tool_29')
    assert.equal(typeof turn.at(-1)[1].p_last_action_at, 'string')
    at += 30_000
    await fx.host.handle({ type: 'configure', config: fx.config })
    assert.equal(reports().length - before, 2)
  } finally { await fx.close() }
})

test('a preparation failure is disclosed once; a lost delivery acknowledgment survives restart with the same identity', async () => {
  const caller = { sessionId: 'edb18513-6477-4c4d-8766-049227046427', deviceId: 'acceptance-computer', name: '个人助理', harness: 'pi', platformModel: 'platform:free', transport: 'acp' }
  let attempts = 0, turns = 0, journal, original
  const fx = await fixture(async () => { turns++; throw new Error('must not run the model') }, {
    prepare: ({ cloud }) => {
      const access = cloud.modelAccess
      cloud.modelAccess = body => {
        if (body.action === 'issue') { attempts++; throw new TypeError('fetch failed', { cause: Object.assign(new Error('private endpoint'), { code: 'ECONNRESET' }) }) }
        return access(body)
      }
    },
    onSessionReply: () => { throw new Error('acknowledgment lost') },
  })
  try {
    await fx.host.invoke('agentSession.spawn', [caller, { action: 'spawn', harness: 'pi', prompt: '执行一次任务' }], 'preparation-failed')
    await until(async () => {
      const state = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
      return Object.values(state.jobs).some(job => job.failureNotice?.nextAttemptAt)
    }, fx.events)
    assert.equal(attempts, 1)
    assert.equal(turns, 0)
    assert.equal(fx.sessionReplies.length, 1)
    original = fx.sessionReplies[0].args[1]
    assert.equal(original.text, '手机上的任务没做成：网络连接总是断开。')
    assert.doesNotMatch(original.text, /job|fetch|重发|[\da-f]{8}-/)
    journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    const job = Object.values(journal.jobs)[0]
    assert.equal(job.status, 'failed')
    assert.equal(job.error, original.text)
    assert.equal(job.failureNotice.status, 'pending')
    job.failureNotice.nextAttemptAt = new Date(0).toISOString() // The recovery interval has elapsed on restart.
  } finally { await fx.close() }
  const recovered = await fixture(async () => { turns++; throw new Error('must not replay the failed task') }, { prepare: async ({ root }) => {
    const directory = join(root, 'hosts', ownerId)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'host.json'), JSON.stringify(journal))
  } })
  try {
    await until(() => recovered.sessionReplies.length === 1, recovered.events)
    assert.deepEqual(recovered.sessionReplies[0].args[1], original)
    assert.equal(turns, 0)
    await until(async () => Object.values(JSON.parse(await readFile(join(recovered.root, 'hosts', ownerId, 'host.json'), 'utf8')).jobs)[0].failureNotice.status === 'sent', recovered.events)
    assert.equal(recovered.sessionReplies.length, 1)
  } finally { await recovered.close() }
})

// A computer asks for a calendar event, and the owner answers on the phone while that computer cannot be reached.
async function answeredWhileAskerAway(optionId) {
  const caller = { sessionId: 'edb18513-6477-4c4d-8766-049227046427', deviceId: 'acceptance-computer', name: '个人助理', harness: 'pi', platformModel: 'platform:free', transport: 'acp' }
  const nativeCall = async (name) => name === 'phone.native' ? { ok: true, data: { event_id: '42' } } : { ok: true }
  let turns = 0, journal, unsent
  const fx = await fixture(async (command, hooks) => {
    if (++turns === 1) await hooks.extraTools.find((tool) => tool.name === 'phone_call').execute('ask-write', { name: 'calendar.events.create', args: { title: '周会', start: '2026-10-21T14:00:00+08:00' } })
    await recordTurn(command, hooks, '好的')
    return { status: 'done', text: '好的' }
  }, { actionFactory: createPhoneActionRuntime, nativeCall, onSessionReply: () => { throw new Error('computer asleep') } })
  try {
    const spawned = await fx.host.invoke('agentSession.spawn', [caller, { action: 'spawn', harness: 'pi', prompt: '建个周会' }], 'answered-offline')
    await until(() => fx.host.state().sessions[0]?.status === 'needs_user', fx.events)
    const snapshot = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: spawned.session_id }])
    assert.match(snapshot.settlements[0].description, /^确认有效期至 /) // what the task page is given, not only what the actions say
    await fx.host.handle({ type: 'host_call', ownerId, source: 'native-ui', id: randomUUID(), channel: 'sessionTimeline.sessionRespond', args: [{ conversationId: spawned.session_id, itemId: snapshot.settlements[0].itemId, kind: 'permission', optionId }] })
    await until(async () => {
      journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
      return Object.values(journal.confirmations)[0].askerNotice?.nextAttemptAt && Object.values(journal.jobs).every((job) => job.status === 'done')
    }, fx.events)
    unsent = fx.sessionReplies.at(-1).args[1]
    Object.values(journal.confirmations)[0].askerNotice.nextAttemptAt = new Date(0).toISOString() // The retry interval has elapsed on restart.
  } finally { await fx.close() }
  // The computer is back when the phone's host restarts.
  const restart = async (native = nativeCall) => {
    const recovered = await fixture(async () => { throw new Error('nothing is left to run') }, { actionFactory: createPhoneActionRuntime, nativeCall: native, prepare: async ({ root }) => {
      const directory = join(root, 'hosts', ownerId)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'host.json'), JSON.stringify(journal))
    } })
    try {
      await until(() => recovered.sessionReplies.length === 1, recovered.events)
      return recovered.sessionReplies[0].args[1]
    } finally { await recovered.close() }
  }
  return { unsent, restart }
}

test('declining while the asking computer is unreachable succeeds, and the answer reaches it later', async () => {
  const { unsent, restart } = await answeredWhileAskerAway('cancel')
  assert.deepEqual(await restart(), unsent)
})

test('a result whose permission was taken back before it could be sent is dropped, and the sentence still goes', async () => {
  const { unsent, restart } = await answeredWhileAskerAway('approve')
  assert.match(unsent.context, /"event_id":"42"/)
  const sent = await restart(async (name) => name === 'permissions.check' ? { ok: false, code: 'not_granted', message: 'taken back' } : { ok: true })
  assert.equal(sent.text, unsent.text)
  assert.equal(sent.context, undefined)
})

test('a run that fails tells the asking agent in the App language, with the raw error beside it', async () => {
  const caller = { sessionId: 'edb18513-6477-4c4d-8766-049227046427', deviceId: 'acceptance-computer', name: '个人助理', harness: 'pi', platformModel: 'platform:free', transport: 'acp' }
  const fx = await fixture(async () => { throw new Error('model output was not valid') })
  try {
    await fx.host.invoke('agentSession.spawn', [caller, { action: 'spawn', harness: 'pi', prompt: '执行一次任务' }], 'run-failed')
    await until(() => fx.sessionReplies.length === 1, fx.events)
    const said = fx.sessionReplies[0].args[1]
    assert.equal(said.text, '手机上的任务没做成。')
    assert.equal(said.context, 'Phone task error: model output was not valid')
  } finally { await fx.close() }
})

async function recordTurn(command, hooks, text) {
  const directory = join(process.env.GUGU_AGENT_HOME, command.sessionId, command.contextEpoch, 'sessions')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'actual-session.jsonl')
  let previous = null
  try { const entries = (await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse); previous = entries.at(-1).id } catch (error) { if (error.code !== 'ENOENT') throw error }
  const at = Date.now()
  const userId = randomUUID()
  const agentMessageId = randomUUID()
  await hooks.onRecord({ path, providerSessionId: command.sessionId })
  const user = { type: 'message', id: userId, parentId: previous, timestamp: new Date(at).toISOString(), message: { role: 'user', timestamp: at, content: command.prompt } }
  const answer = { type: 'message', id: agentMessageId, parentId: userId, timestamp: new Date(at + 1).toISOString(), message: { role: 'assistant', timestamp: at + 1, content: [{ type: 'text', text }], stopReason: 'stop' } }
  const lines = [user, answer].map((entry) => `${JSON.stringify(entry)}\n`).join('')
  if (previous) await appendFile(path, lines)
  else await writeFile(path, `${JSON.stringify({ type: 'session', version: 3, id: command.sessionId, cwd: directory, timestamp: new Date(at).toISOString() })}\n${lines}`)
  hooks.emit({ type: 'pi_live', kind: 'committed', id: `phone-input:${command.jobId}`, recordId: userId })
}

test('the real host journals every personal reply before publication and transcript reads do not publish again', async () => {
  const durable = []
  const revisions = ['9007199254740991', '9007199254740992', '9007199254740993']
  const settled = Promise.withResolvers()
  const fx = await fixture(async (command, hooks) => {
    await recordTurn(command, hooks, '任务最终回复')
    for (const [id, text] of [['first', '个人过程回复'], ['second', '任务最终回复']]) {
      const event = { type: 'pi_live', kind: 'complete', id: `${command.jobId}:${id}`, at: 1730000000123, content: [{ type: 'text', text }] }
      hooks.emit(event); hooks.emit(event)
      hooks.emit({ type: 'pi_live', kind: 'committed', id: event.id, recordId: `provider-${id}` })
    }
    return { status: 'done', text: '任务最终回复' }
  }, { prepare: async ({ root, cloud, events }) => {
    const append = events.push.bind(events)
    events.push = (event) => {
      const length = append(event)
      if (event.accountRevision === revisions.at(-1) && event.sessions[0].lastJobStatus === 'done') settled.resolve()
      return length
    }
    const rpc = cloud.rpc
    cloud.rpc = async (schema, name, args) => {
      if (name === 'publish_native_conversation_message') {
        const saved = JSON.parse(await readFile(join(root, 'hosts', ownerId, 'host.json'), 'utf8'))
        const outbox = saved.conversationOutbox[args.p_message_id]
        assert.ok(outbox)
        const message = Object.values(saved.jobs[outbox.jobId].personalMessages).find(item => item.publicationId === args.p_message_id)
        assert.ok(message)
        assert.equal(message.occurredAt, args.p_occurred_at)
        const account_revision = revisions[durable.push(args.p_message_id) - 1]
        return { ...await rpc(schema, name, args), account_revision }
      }
      return rpc(schema, name, args)
    }
  } })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '真实个人输入' }], randomUUID())
    await settled.promise
    assert.equal(new Set(durable).size, 3)
    await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    await fx.host.invoke('sessionTimeline.sessionsList', [])
    assert.equal(durable.length, 3)
    const saved = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.deepEqual(Object.values(saved.conversationOutbox).map(item => [item.id, item.status, item.receipt.account_revision]),
      durable.map((id, index) => [id, 'published', revisions[index]]))
  } finally { await fx.close() }
})

test('host authentication recovery publishes an already journaled reply with its original UUID', async () => {
  let release, started
  const pending = new Promise(resolve => { release = resolve })
  const entered = new Promise(resolve => { started = resolve })
  const fx = await fixture(async (_command, hooks) => {
    started(); await pending
    hooks.emit({ type: 'pi_live', kind: 'complete', id: 'personal-reply', at: 1730000000123, content: [{ type: 'text', text: '鉴权恢复前已接纳的回复' }] })
    return { status: 'done', text: '鉴权恢复前已接纳的回复' }
  })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '真实个人输入' }], randomUUID())
    await entered
    await fx.authChanged(null, new Error('temporary auth outage'))
    release()
    await until(() => fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    const saved = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    const reply = Object.values(saved.conversationOutbox).find(item => item.role === 'assistant')
    assert.equal(reply.status, 'pending')
    assert.equal(fx.calls.some(([name, args]) => name === 'publish_native_conversation_message' && args.p_message_id === reply.id), false)
    await fx.authChanged({ access_token: 'refreshed', refresh_token: 'rotated', expires_at: 2000000000 })
    await until(() => fx.calls.some(([name, args]) => name === 'publish_native_conversation_message' && args.p_message_id === reply.id), fx.events)
    await until(async () => JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8')).conversationOutbox[reply.id].status === 'published', fx.events)
  } finally { release(); await fx.close() }
})

test('a local create runs its first input directly and reads the actual Pi result without any DM messages', async () => {
  const fx = await fixture(async (command, hooks) => {
    assert.equal(command.prompt, '直接在任务页查日程')
    assert.match(hooks.systemPrompt, /This turn's source is task/)
    assert.ok(hooks.systemPrompt.includes(PHONE_GUIDE_RULE))
    assert.ok(hooks.extraTools.some((tool) => tool.name === 'guide_read'))
    await recordTurn(command, hooks, '任务页真实结果')
    return { status: 'done', text: '任务页真实结果' }
  })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '直接在任务页查日程' }], 'direct-task-create')
    await until(() => fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    assert.deepEqual(fx.messages, [])
    assert.equal(fx.calls.some(([name]) => name === 'send_message_idempotent'), false)
    const snapshot = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    assert.match(JSON.stringify(snapshot.turns), /任务页真实结果/)
    assert.match(JSON.stringify(snapshot.turns), /直接在任务页查日程/)
    assert.equal(snapshot.turns[0].outcome.kind, 'done')
    const list = await fx.host.invoke('sessionTimeline.sessionsList', [])
    assert.equal(list.projects[0].name, '手机任务')
    assert.equal(list.sessions[0].supported, true)
  } finally { await fx.close() }
})

test('a newly created task persists its first context before admission and is readable while Pi has no record yet', async () => {
  let provisioningAtCompletion
  const completionReached = new Promise((resolve) => { provisioningAtCompletion = resolve })
  let releaseCompletion
  const completionGate = new Promise((resolve) => { releaseCompletion = resolve })
  let releaseModel
  const modelGate = new Promise((resolve) => { releaseModel = resolve })
  let runningContext
  const fx = await fixture(async (command, hooks) => {
    runningContext = command.contextEpoch
    await recordTurn(command, hooks, '首轮已完成')
    return { status: 'done', text: '首轮已完成' }
  })
  const originalRpc = fx.cloud.rpc
  fx.cloud.rpc = async (schema, name, args) => {
    if (name === 'complete_agent_provision') { provisioningAtCompletion(); await completionGate }
    return originalRpc(schema, name, args)
  }
  const originalAccess = fx.cloud.modelAccess
  fx.cloud.modelAccess = async (body) => {
    if (body.action === 'issue') await modelGate
    return originalAccess(body)
  }
  let creating
  try {
    creating = fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '首次创建后直接进入这条任务' }], randomUUID())
    await completionReached
    // This is before the initial input exists and before drain can initialize a turn. The
    // first context must already be durable, or the concurrent create summary can read the
    // empty epoch and reject its own result when the first job initializes it during IO.
    const beforeAdmission = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    const firstContext = beforeAdmission.agents[agentId].contextEpoch
    assert.match(firstContext ?? '', /^[0-9a-f-]{36}$/i)
    assert.deepEqual(beforeAdmission.jobs, {})
    releaseCompletion()
    const created = await creating
    assert.equal(created.session.supported, true, created.session.unsupportedReason)
    const initial = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    assert.match(JSON.stringify(initial), /首次创建后直接进入这条任务/)
    assert.equal(runningContext, undefined)
    releaseModel()
    await until(() => fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    assert.equal(runningContext, firstContext)
    assert.equal(fx.commands.length, 1)
  } finally {
    releaseCompletion(); releaseModel()
    await creating?.catch(() => undefined)
    await fx.close()
  }
})

test('notification cancellation matches the active job exactly and preserves the next queued task', async () => {
  let releaseIssue
  const issueGate = new Promise((resolve) => { releaseIssue = resolve })
  let releaseTurn
  const turnGate = new Promise((resolve) => { releaseTurn = resolve })
  let issues = 0
  let cancellations = 0
  const fx = await fixture(async (command, hooks) => {
    hooks.emit({ type: 'pi_live', kind: 'phase', phase: 'model' })
    await turnGate
    await recordTurn(command, hooks, '排队任务已完成')
    return { status: 'done', text: '排队任务已完成' }
  }, { cancelTurn: () => { cancellations++; return true } })
  const originalAccess = fx.cloud.modelAccess
  fx.cloud.modelAccess = async (body) => {
    if (body.action === 'issue' && ++issues === 1) await issueGate
    return originalAccess(body)
  }
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '第一件任务' }], randomUUID())
    await until(() => issues === 1 && fx.host.state().execution?.phase === 'preparing', fx.events)
    const first = fx.host.state().execution
    const queued = await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: '下一件排队任务', clientRequestId: randomUUID() }], randomUUID())
    assert.equal(queued.accepted, true)
    await fx.host.handle({ type: 'cancel', ownerId, sessionId: first.sessionId, jobId: first.jobId })
    assert.equal(fx.host.state().execution.phase, 'stopping')
    assert.equal(cancellations, 1)
    releaseIssue()
    await until(() => fx.host.state().execution?.jobId !== first.jobId && fx.host.state().execution?.phase === 'model', fx.events)
    const second = fx.host.state().execution
    await fx.host.handle({ type: 'cancel', ownerId, sessionId: first.sessionId, jobId: first.jobId })
    assert.deepEqual(fx.host.state().execution, second)
    assert.equal(cancellations, 1)
    releaseTurn()
    await until(() => fx.host.state().sessions[0]?.lastJobStatus === 'done' && fx.host.state().execution === null, fx.events)
    const snapshot = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    assert.match(JSON.stringify(snapshot.turns), /排队任务已完成/)
  } finally { releaseIssue(); releaseTurn(); await fx.close() }
})

test('remote session_stop waits for Pi to end and returns its final state with queued follow-ups cancelled', async () => {
  let releaseTurn
  const turnGate = new Promise(resolve => { releaseTurn = resolve })
  let entered = false
  let cancelled = false
  const fx = await fixture(async () => {
    entered = true
    await turnGate
    return { status: 'cancelled', text: '' }
  }, { cancelTurn: () => { cancelled = true; return true } })
  let stopping
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '产生一份文件' }], randomUUID())
    await until(() => entered, fx.events)
    const sessionId = fx.host.state().sessions[0].sessionId
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: '追加要求', clientRequestId: randomUUID() }], randomUUID())
    let returned = false
    stopping = fx.host.invoke('agentSession.stop', [{ sessionId: randomUUID(), deviceId: 'cloud-device' }, { action: 'stop', session_id: sessionId }])
      .then(result => { returned = true; return result })
    await until(() => cancelled && fx.host.state().execution?.phase === 'stopping', fx.events)
    assert.equal(returned, false)
    releaseTurn()
    const result = await stopping
    assert.equal(result.session_id, sessionId)
    assert.equal(result.status, 'idle')
    assert.equal(result.detail, 'plain')
    assert.equal(result.cancelled, true)
    assert.equal(result.settled, true)
    assert.equal(fx.host.state().execution, null)
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.equal(Object.values(journal.jobs).length, 2)
    assert.ok(Object.values(journal.jobs).every(job => job.status === 'cancelled'))
    assert.deepEqual(fx.messages, [])
    assert.deepEqual(journal.artifacts ?? {}, {})
  } finally { releaseTurn(); await stopping?.catch(() => undefined); await fx.close() }
})

test('a turn being stopped can still be read, so a page following it learns how it ended', async () => {
  let release, started = false
  const gate = new Promise((resolve) => { release = resolve })
  // Stopped, and not yet over: the engine takes a moment to let go of its model request.
  const fx = await fixture(async () => { started = true; await gate; return { status: 'cancelled', text: '' } })
  try {
    const { conversationId } = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: 'long task' }], randomUUID())
    await until(() => started, fx.events)
    await fx.host.invoke('sessionTimeline.sessionCancel', [{ conversationId }], randomUUID())
    assert.equal(fx.host.state().execution.phase, 'stopping')
    assert.equal((await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId }])).turns.length, 1)
    release()
    await until(() => fx.host.state().execution === null, fx.events)
    assert.equal((await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId }])).turns[0].outcome.kind, 'cancelled')
  } finally { release(); await fx.close() }
})

test("a stop by the person holds their waiting follow-up until they send it now; nothing starts it on its own", async () => {
  let releaseTurn
  const turnGate = new Promise(resolve => { releaseTurn = resolve })
  const prompts = []
  const fx = await fixture(async (command) => {
    prompts.push(command.prompt)
    if (prompts.length === 1) { await turnGate; return { status: 'cancelled', text: '' } }
    return { status: 'done', text: '好的' }
  })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '产生一份文件' }], randomUUID())
    await until(() => prompts.length === 1, fx.events)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: '追加要求', clientRequestId: randomUUID() }], randomUUID())
    await fx.host.invoke('sessionTimeline.sessionCancel', [{ conversationId: created.conversationId }], randomUUID())
    releaseTurn()
    const journal = async () => JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    await until(async () => Object.values((await journal()).jobs).some(job => job.prompt === '产生一份文件' && job.status !== 'running'), fx.events)
    const followUp = Object.values((await journal()).jobs).find(job => job.prompt === '追加要求')
    assert.equal(followUp.status, 'queued')
    assert.equal(followUp.held, true)
    await until(() => fx.host.state().execution === null, fx.events)
    assert.deepEqual(prompts, ['产生一份文件'])
    await fx.host.invoke('sessionTimeline.sessionQueue', [{ conversationId: created.conversationId, action: { kind: 'send-now', id: followUp.clientMessageId } }], randomUUID())
    await until(() => prompts.length === 2, fx.events)
    assert.deepEqual(prompts, ['产生一份文件', '追加要求'])
  } finally { releaseTurn(); await fx.close() }
})

test('the native task page approves a fixed phone operation once while a forged remote UI source is refused', async () => {
  let turns = 0
  const writes = []
  const prompts = []
  const fx = await fixture(async (command, hooks) => {
    turns++
    prompts.push(command.prompt)
    if (turns === 1) {
      const result = await hooks.extraTools.find((tool) => tool.name === 'phone_call').execute('calendar-create', { name: 'calendar.events.create', args: { title: '任务页确认日程', start: '2026-10-21T14:00:00+08:00', end: '2026-10-21T14:30:00+08:00' } })
      assert.equal(result.details.code, 'needs_confirmation')
    }
    await recordTurn(command, hooks, turns === 1 ? '请在任务页确认本次操作' : '主人确认后已创建日程')
    return { status: 'done', text: turns === 1 ? '请在任务页确认本次操作' : '主人确认后已创建日程' }
  }, { actionFactory: createPhoneActionRuntime, nativeCall: async (name, args, _signal, metadata) => {
    if (name === 'permissions.check' || name === 'permissions.preflight') return { ok: true }
    writes.push({ name, args, metadata }); return { ok: true, data: { event_id: '42' }, permissionRequirements: { permissions: ['android.permission.WRITE_CALENDAR'], mediaRefs: [] } }
  } })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '创建日程' }], randomUUID())
    await until(() => fx.host.state().sessions[0]?.status === 'needs_user', fx.events)
    const snapshot = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    assert.equal(snapshot.settlements.length, 1)
    assert.equal(snapshot.settlements[0].state, 'pending')
    // Nothing has happened since it began to wait, so the bell keeps counting it.
    const [wait] = (await fx.host.invoke('sessions.attentionEvents', [null])).events
    assert.equal(Date.parse((await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions[0].lastInteractedAt), wait.at)
    // The App sends its language with the host's configuration; the waiting card follows it.
    const waiting = async () => (await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])).settlements[0].options.map((option) => option.name)
    assert.deepEqual(await waiting(), ['允许这一次', '取消'])
    await fx.host.handle({ type: 'configure', config: { ...fx.config, locale: 'en-US' } })
    assert.deepEqual(await waiting(), ['Allow once', 'Cancel'])
    const offered = await fx.host.invoke('sessionTimeline.sessionCreateOptions', [])
    assert.deepEqual([offered.projects[0].name, offered.harnesses[0].name], ['Phone tasks', 'Phone agent'])
    await fx.host.handle({ type: 'configure', config: { ...fx.config, locale: 'zh-CN' } })
    const input = { conversationId: created.conversationId, itemId: snapshot.settlements[0].itemId, kind: 'permission', optionId: 'approve', by: ownerId, source: 'native-ui' }
    await assert.rejects(fx.host.invoke('sessionTimeline.sessionRespond', [input], randomUUID()), /不能代替主人/)
    assert.equal(writes.length, 0)
    const id = randomUUID()
    await fx.host.handle({ type: 'host_call', ownerId, source: 'native-ui', id, channel: 'sessionTimeline.sessionRespond', args: [input] })
    assert.equal(fx.events.find((event) => event.type === 'host_result' && event.id === id).result.accepted, true)
    await until(() => writes.length === 1 && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    assert.equal(writes[0].args.args.title, '任务页确认日程')
    assert.equal(writes[0].metadata.approval.ownerId, ownerId)
    const repeated = randomUUID()
    await fx.host.handle({ type: 'host_call', ownerId, source: 'native-ui', id: repeated, channel: 'sessionTimeline.sessionRespond', args: [input] })
    assert.equal(fx.events.find((event) => event.type === 'host_result' && event.id === repeated).result.accepted, false)
    assert.equal(writes.length, 1)
    assert.deepEqual(fx.messages, [])
    const completed = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    assert.equal(completed.settlements[0].state, 'resolved')
    assert.match(JSON.stringify(completed.turns), /主人确认后已创建日程/)
    // The model is told the trusted result; the chat shows only what the person answered.
    const answered = `允许：${snapshot.settlements[0].title}`
    assert.ok(prompts[1].startsWith(`${answered}\n\nThe phone host handled this action`))
    assert.match(prompts[1], /"event_id":"42"/)
    assert.equal(completed.turns.flatMap((turn) => turn.items).filter((item) => item.kind === 'message' && item.role === 'user').at(-1).text, answered)
    assert.doesNotMatch(JSON.stringify(completed.turns), /phone host handled|trusted result/)
  } finally { await fx.close() }
})

test('real phone device IDs register honestly, and remote spawn completes the canonical saga before returning a durable session', async () => {
  let turn
  const fx = await fixture(async (command, hooks) => {
    turn = command
    assert.match(command.prompt, /route="session-direct"/)
    const target = hooks.extraTools.find((tool) => tool.name === 'session_message')
    await target.execute('reply-call', { to: ['session:edb18513-6477-4c4d-8766-049227046427'], text: '手机已完成', reply_to_message_id: command.prompt.match(/msg="(msg:[^"]+)/)[1] })
    return { status: 'done', text: '已通过咕咕回复' }
  })
  try {
    const caller = { sessionId: 'edb18513-6477-4c4d-8766-049227046427', deviceId: `phone-${randomUUID()}-${ownerId}`, name: '云端智能体', harness: 'pi', platformModel: 'platform:free', transport: 'acp' }
    fx.devices.push({ device_id: caller.deviceId, label: 'Cloud', hostname: 'cloud', user_id: ownerId, platform: 'linux', status: 'online', last_seen_at: new Date().toISOString(), capabilities: { terminals: [], runtimes: ['pi'], host_runtime_capability: 1 } })
    const action = { action: 'spawn', harness: 'pi', prompt: '查今天的日程' }
    const result = await fx.host.invoke('agentSession.spawn', [caller, action], 'durable-spawn-request')
    assert.equal(result.agent_user_id, agentId)
    assert.equal(result.provider_id, 'pi')
    assert.equal(fx.commands.length, 1)
    assert.equal(fx.commands[0].status, 'done')
    assert.equal((await fx.host.invoke('agentSession.spawn', [caller, action], 'durable-spawn-request')).session_id, result.session_id)
    assert.equal(fx.commands.length, 1)
    await until(() => fx.sessionReplies.length > 0, fx.events)
    assert.equal(turn.sessionId, result.session_id)
    assert.equal(fx.sessionReplies.length, 1)
    const registrations = fx.calls.filter(([name]) => name === 'upsert_device').map(([, row]) => row)
    assert.equal(registrations[0].device_id, deviceId)
    assert.equal(registrations[0].capabilities.host_runtime_capability, 1)
    assert.deepEqual(registrations[0].capabilities.runtimes, [])
    assert.equal(registrations.at(-1).capabilities.host_runtime_capability, 1)
    assert.equal(fx.host.state().lastHeartbeatAt > 0, true)
    assert.deepEqual(await fx.host.invoke('agentSession.locate', [caller, { action: 'locate', session_ids: [result.session_id, randomUUID()] }], randomUUID()), { session_ids: [result.session_id] })
  } finally { await fx.close() }
})

test('the envelope carries the message seq, and a reply written as #<seq> lands on that message', async () => {
  const fx = await fixture(async (command, hooks) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    const seq = command.prompt.match(/ seq="(\d+)"/)[1]
    await hooks.extraTools.find((item) => item.name === 'message_send')
      .execute('call-seq', { chat_id: chatId, text: '收到', to_user_ids: [`user:${ownerId}`], reply_to_message_id: `#${seq}` })
    return { status: 'done', text: '已回复' }
  })
  const messageId = randomUUID()
  const row = { chat_id: chatId, chat_kind: 'dm', chat_public_id: null, id: messageId, seq: 3, sender_user_id: ownerId, sender_type: 'human', sender_display_name: '主人', content: '看一下', content_type: 'text', to_user_ids: [agentId], is_whisper: false, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() }
  fx.inboxRows.push(row)
  fx.history.push({ ...row, seq: 2, id: randomUUID() }, row, { ...row, seq: 4, id: randomUUID() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '看一下' }], 'local-seq-request')
    await until(() => fx.messages.some((message) => message.p_sender_user_id === agentId), fx.events)
    assert.equal(fx.messages.find((message) => message.p_sender_user_id === agentId).p_reply_to_message_id, messageId)
    assert.deepEqual(fx.calls.filter(([name]) => name === 'messages_by_id_as').map(([, args]) => args.p_id), ['#3'])
  } finally { await fx.close() }
})

test('a local initial message enters the shared inbox envelope and replies with its own identity and stable message ID', async () => {
  const fx = await fixture(async (command, hooks) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    assert.match(command.prompt, /route="chat"/)
    assert.match(command.prompt, new RegExp(chatId))
    const tool = hooks.extraTools.find((item) => item.name === 'message_send')
    const args = { chat_id: chatId, text: '日历结果', to_user_ids: [`user:${ownerId}`], reply_to_message_id: command.prompt.match(/msg="(msg:[^"]+)/)[1] }
    await tool.execute('call-one', args)
    // A transport replay retains its admitted tool-call identity. Identical text
    // in a new tool call is a new message, not evidence of a retry.
    await tool.execute('call-one', args)
    return { status: 'done', text: '已回复' }
  })
  const messageId = randomUUID()
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', chat_public_id: null, id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', sender_display_name: '主人', content: '查今天的日程', content_type: 'text', to_user_ids: [agentId], is_whisper: false, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '查今天的日程' }], 'local-create-request')
    await until(() => fx.messages.some((message) => message.p_sender_user_id === agentId), fx.events)
    const replies = fx.messages.filter((message) => message.p_sender_user_id === agentId)
    assert.equal(replies.length, 1)
    assert.equal(replies[0].p_reply_to_message_id, messageId)
    assert.deepEqual(replies[0].p_to_user_ids, [ownerId])
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.equal(inboxJob(journal, messageId).prompt.includes('gugu_delivery'), true)
    assert.equal(JSON.stringify(journal).includes('private-turn-token'), false)
  } finally { await fx.close() }
})

test('two separately admitted owner notices retain distinct IDs even when their text is identical', async () => {
  const fx = await fixture(async (command, hooks) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    const tool = hooks.extraTools.find(item => item.name === 'message_send')
    const args = { chat_id: chatId, text: '相同文字的新消息', to_user_ids: [`user:${ownerId}`] }
    await tool.execute('first-notice', args)
    await tool.execute('second-notice', args)
    await tool.execute('first-notice', args)
    return { status: 'done', text: '' }
  })
  const messageId = randomUUID()
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', chat_public_id: null, id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', sender_display_name: '主人', content: '通知我两次', content_type: 'text', to_user_ids: [agentId], is_whisper: false, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '通知我两次' }], 'two-owner-notices')
    await until(async () => inboxJob(JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8')), messageId)?.status === 'done', fx.events)
    const replies = fx.messages.filter(message => message.p_sender_user_id === agentId)
    assert.equal(replies.length, 2)
    assert.notEqual(replies[0].p_message_id, replies[1].p_message_id)
  } finally { await fx.close() }
})

test('a failed chat turn is said in the chat as the desktop says it: one system notice, its raw error, addressing no one', async () => {
  const fx = await fixture(async (command) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    return { status: 'failed', text: '', error: 'simulated model failure with private detail' }
  })
  const messageId = randomUUID()
  // What is on disk at the moment the notice goes out: a failure said in the chat is already durable in the task.
  const onDiskAtNotice = []
  const from = fx.cloud.chat.from
  fx.cloud.chat.from = (table) => {
    const query = from(table)
    if (table !== 'messages') return query
    const insert = query.insert
    query.insert = async (row) => {
      onDiskAtNotice.push(inboxJob(JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8')), messageId).status)
      return insert(row)
    }
    return query
  }
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', chat_public_id: null, id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', sender_display_name: '主人', content: '你好', content_type: 'text', to_user_ids: [agentId], is_whisper: false, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '你好' }], 'failing-chat-turn')
    await until(() => fx.notices.length > 0, fx.events)
    assert.equal(fx.notices.length, 1)
    assert.deepEqual(onDiskAtNotice, ['failed'])
    const [notice] = fx.notices
    assert.deepEqual(Object.keys(notice).sort(), ['chat_id', 'client_message_id', 'content', 'content_type', 'id', 'sender_user_id'])
    assert.equal(notice.chat_id, chatId)
    assert.equal(notice.sender_user_id, agentId)
    assert.equal(notice.content_type, 'system')
    assert.equal(notice.content, 'simulated model failure with private detail')
    assert.equal(fx.messages.some((message) => message.p_sender_user_id === agentId), false)
    // The task keeps the failure too: failed job, its error.
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.equal(inboxJob(journal, messageId).status, 'failed')
    assert.match(inboxJob(journal, messageId).error, /simulated model failure/)
  } finally { await fx.close() }
})

test('a quota failure on a phone is said in the chat too, in the gateway\'s own words, as the desktop says it', async () => {
  // The gateway's credit refusal as Pi records it (tests/fixtures/failures/corpus.json gw-400-gugu-credits); its reason picks Top up.
  const error = '400: {"message":"咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。","code":"credits_exhausted"}'
  const fx = await fixture(async (command) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    return { status: 'failed', text: '', error }
  })
  const messageId = randomUUID()
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', chat_public_id: null, id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', sender_display_name: '主人', content: '你好', content_type: 'text', to_user_ids: [agentId], is_whisper: false, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '你好' }], 'quota-chat-turn')
    await until(() => fx.notices.length > 0, fx.events)
    assert.equal(fx.notices.length, 1)
    const [notice] = fx.notices
    assert.equal(notice.content_type, 'system')
    assert.match(notice.client_message_id, /:creditsQuota$/)
    assert.equal(notice.content, error)
  } finally { await fx.close() }
})

test('a failed chat turn still posts its notice when saving the failure fails', async () => {
  let journalDirectory
  const fx = await fixture(async (command) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    // The save before the notice cannot write: its directory is gone until the notice goes out.
    await rename(journalDirectory, `${journalDirectory}.away`)
    return { status: 'failed', text: '', error: 'simulated model failure' }
  })
  journalDirectory = join(fx.root, 'hosts', ownerId)
  const from = fx.cloud.chat.from
  fx.cloud.chat.from = (table) => {
    const query = from(table)
    if (table !== 'messages') return query
    const insert = query.insert
    query.insert = async (row) => { await rename(`${journalDirectory}.away`, journalDirectory); return insert(row) }
    return query
  }
  const messageId = randomUUID()
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', chat_public_id: null, id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', sender_display_name: '主人', content: '你好', content_type: 'text', to_user_ids: [agentId], is_whisper: false, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '你好' }], 'failing-save-turn')
    await until(() => fx.notices.length > 0, fx.events)
    assert.equal(fx.notices.length, 1)
    assert.equal(fx.notices[0].content_type, 'system')
  } finally { await fx.close() }
})

test('a failed turn on a whispered message posts no public notice: it would tell the chat who was whispered to', async () => {
  const fx = await fixture(async (command) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    return { status: 'failed', text: '', error: 'simulated model failure with private detail' }
  })
  const messageId = randomUUID()
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', chat_public_id: null, id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', sender_display_name: '主人', content: '悄悄话', content_type: 'text', to_user_ids: [agentId], is_whisper: true, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '悄悄话' }], 'failing-whisper-turn')
    await until(async () => inboxJob(JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8')), messageId)?.status === 'failed', fx.events)
    assert.deepEqual(fx.notices, [])
    assert.equal(fx.messages.some((message) => message.p_sender_user_id === agentId), false)
  } finally { await fx.close() }
})

test('an image attachment is durably admitted as the desktop reads it, a reference to fetch, without fetching bytes during inbox delivery', async () => {
  let prompt
  const itemId = randomUUID()
  const fx = await fixture(async (command, hooks) => {
    if (!command.prompt.includes('gugu_delivery')) return { status: 'done', text: '' }
    prompt = command.prompt
    assert.match(prompt, /calendar\.png/)
    assert.ok(prompt.includes(`[Not on this computer. To read or change it: download_file {file: "gugu-file://${itemId}"}]`), prompt)
    assert.equal(prompt.includes('[Image attached at local path:'), false)
    await hooks.extraTools.find((item) => item.name === 'message_send').execute('ack-image', { chat_id: chatId, text: '已收到附件消息', to_user_ids: [`user:${ownerId}`] })
    return { status: 'done', text: '已回复' }
  })
  const messageId = randomUUID()
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', content: '[附件] calendar.png (image/png)\n[Size] 42\n[Kind] image\n[Caption]\n收到后告诉我', content_type: 'attachment', to_user_ids: [agentId], file_item_id: itemId, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', model: 'platform:free', prompt: '收附件' }], 'image-metadata')
    await until(() => fx.messages.some((message) => message.p_sender_user_id === agentId), fx.events)
    // In-memory completion precedes the journal's asynchronous save. Assert the admitted
    // message itself is durable, rather than racing a different/unsaved idle snapshot.
    await until(async () => inboxJob(JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8')), messageId)?.status === 'done', fx.events)
    assert.match(prompt, new RegExp(`msg:${messageId}`))
    assert.equal(fx.inboxRows.length, 0)
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.equal(inboxJob(journal, messageId).status, 'done')
  } finally { await fx.close() }
})

test('revoking OS permission after a successful phone read prevents data from reaching the chat', async () => {
  const permissionChecks = []
  let releaseActionReports
  const actionReports = new Promise((resolve) => { releaseActionReports = resolve })
  let pendingActionReports = 0
  const fx = await fixture(async (_command, hooks) => {
    hooks.emit({ type: 'tool_start', name: 'fixture_calendar_read' })
    await hooks.extraTools.find((tool) => tool.name === 'fixture_calendar_read').execute('read-call', {})
    await hooks.extraTools.find((tool) => tool.name === 'message_send').execute('reply-call', { chat_id: chatId, text: 'private-calendar-fixture-9123', to_user_ids: [`user:${ownerId}`] })
    return { status: 'done', text: 'must not be delivered' }
  }, {
    nativeCall: async (name, args) => { permissionChecks.push([name, args]); return { ok: false, code: 'os_permission', message: '日历系统权限已撤销' } },
    actionFactory: async () => ({ confirmationForMessage: () => null, cancel: async () => undefined, tools: ({ job }) => [{ name: 'fixture_calendar_read', execute: async () => { job.usedGroups = ['calendar']; return {} } }] }),
    prepare: ({ cloud }) => {
      const rpc = cloud.identity.rpc
      cloud.identity.rpc = async (name, args) => {
        if (name === 'set_agent_runtime_state' && args.p_last_action_at) {
          pendingActionReports++
          await actionReports
        }
        return rpc(name, args)
      }
    },
  })
  const messageId = randomUUID()
  fx.inboxRows.push({ chat_id: chatId, chat_kind: 'dm', id: messageId, seq: 1, sender_user_id: ownerId, sender_type: 'human', content: '查询日历', content_type: 'text', to_user_ids: [agentId], file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: new Date().toISOString() })
  try {
    await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '查询日历' }], 'revoke-in-flight')
    await until(() => fx.events.some((event) => event.type === 'turn_failed'), fx.events)
    // Failure is emitted before runJob's finally block reports the settled state, and that
    // block first awaits the timeline and journal saves, so the report starts later.
    // Wait for that held job report instead of assuming it already started, then release it.
    await until(() => pendingActionReports > 0, fx.events)
    releaseActionReports()
    await until(() => fx.calls.filter(([name]) => name === 'set_agent_runtime_state').at(-1)?.[1].p_agent_status === 'error', fx.events)
    assert.ok(permissionChecks.length > 0)
    for (const check of permissionChecks) assert.deepEqual(check, ['permissions.check', { groups: ['calendar'], requirements: [] }])
    assert.equal(fx.messages.some((message) => message.p_content.includes('private-calendar-fixture-9123')), false)
    // turn_failed precedes the asynchronous status publication; inspect its settled error report.
    await until(() => fx.calls.filter(([name]) => name === 'set_agent_runtime_state').at(-1)?.[1].p_agent_status === 'error', fx.events)
    const report = fx.calls.filter(([name]) => name === 'set_agent_runtime_state').at(-1)[1]
    assert.equal(typeof report.p_last_action_at, 'string')
    assert.equal(report.p_agent_status, 'error')
  } finally { releaseActionReports(); await fx.close() }
})

test('native hostCall creation reuses clientRequestId across transports and reports a real pending group approval', async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  try {
    const clientRequestId = randomUUID()
    const args = [{ harness: 'pi', title: '手机智能体', model: 'platform:free', prompt: '等任务', chatId: groupId, clientRequestId }]
    await fx.host.handle({ type: 'host_call', ownerId, id: randomUUID(), channel: 'sessionTimeline.sessionCreate', args })
    const first = fx.events.find((event) => event.type === 'host_result').result
    assert.deepEqual(first.birthGroup, { chatId: groupId, status: 'pending_approval' })
    assert.equal(first.agentUserId, agentId); assert.equal(first.chatId, chatId)
    await fx.host.handle({ type: 'host_call', ownerId, id: randomUUID(), channel: 'sessionTimeline.sessionCreate', args })
    assert.equal(fx.commands.length, 1)
    assert.equal(fx.calls.filter(([name]) => name === 'add_group_agent_v2').length, 1)
    await assert.rejects(fx.host.invoke('sessionTimeline.sessionCreate', [{ ...args[0], prompt: 'changed intent' }], randomUUID()), /cannot change/)
  } finally { await fx.close() }
})

/** Model the official saga's phase gates, including the same-identity failed retry. */
function provisionCase(input = {}) {
  const options = { commandResults: ['done'], ...input }
  const calls = []
  const commands = []
  const store = { state: { requests: {}, agents: {} }, save: async () => { if (options.saveError) throw new Error('journal save failed') } }
  let row = null
  let identities = 0
  const read = () => ({ select: () => read(), eq: () => read(), single: async () => {
    calls.push(['read_provision', row?.phase])
    return { data: row ? structuredClone(row) : null, error: null }
  } })
  const cloud = {
    identity: { from: (table) => { assert.equal(table, 'agent_provisions'); return read() } },
    chat: { from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { id: groupId, kind: 'group', status: options.groupStatus ?? 'active' }, error: null }) }) }) }) },
    rpc: async (_schema, name, args) => {
      calls.push([name, structuredClone(args)])
      if (name === 'start_agent_provision_operation') {
        row ??= { ...args.p_blueprint.members[0], id: args.p_blueprint.members[0].provision_id, operation_id: args.p_operation_id, device_id: deviceId, phase: 'queued', project_path: null, avatar: null, special_focus: null }
        if (options.startError) throw new Error('start reply lost')
        return { id: args.p_operation_id }
      }
      if (name === 'claim_provision_slots') {
        if (args.p_retry_provision_ids) {
          assert.deepEqual(args.p_retry_provision_ids, [row.id])
          assert.equal(row.phase, 'failed')
          assert.equal(row.agent_user_id, row.provisioned_agent_user_id)
        } else if (row.phase !== 'queued') return []
        row.phase = 'preparing'
        return [structuredClone(row)]
      }
      if (name === 'prepare_agent_provision') {
        assert.equal(row.phase, 'preparing')
        if (row.agent_user_id) assert.equal(commands.find((command) => command.id === row.create_command_id).status, 'error')
        else { identities++; row.agent_user_id = agentId; row.provisioned_agent_user_id = agentId; row.dm_chat_id = chatId }
        const command = { id: randomUUID(), status: 'pending', agentUserId: row.agent_user_id }
        commands.push(command)
        row.create_command_id = command.id
        row.phase = 'awaiting_terminal'
        return structuredClone(row)
      }
      if (name === 'settle_agent_provision_terminal') {
        const status = commands.find((command) => command.id === row.create_command_id).status
        assert.ok(status === 'done' || status === 'error')
        row.phase = status === 'done' ? 'ready' : 'failed'
        row.error = status === 'error' ? 'agent_create_command_error' : null
        return structuredClone(row)
      }
      if (name === 'complete_agent_provision') { assert.ok(['ready', 'completed'].includes(row.phase)); row.phase = 'completed'; return {} }
      if (name === 'send_message_idempotent') return {}
      throw new Error(`unexpected provision RPC ${name}`)
    },
  }
  const originalFrom = cloud.identity.from
  cloud.identity.from = (table) => table !== 'gugu_device_commands' ? originalFrom(table)
    : { select: () => ({ eq: (_key, id) => ({ single: async () => ({ data: commands.find((command) => command.id === id), error: null }) }) }) }
  const provision = createPhoneProvisioner({ ownerId, deviceId, projectId: 'phone-project', root: '/private/phone', cloud, store,
    models: { resolve: async () => { if (options.modelError) throw new Error('model no longer available'); return 'free' } },
    tick: async () => {
      const command = commands.find((entry) => entry.id === row.create_command_id)
      if (command.status !== 'pending') return
      command.status = options.commandResults.shift() ?? 'done'
      if (command.status === 'done') store.state.agents[agentId] = { agentUserId: agentId, sessionId: 'phone-session', chatId }
    },
    admit: async () => undefined, inbox: async () => undefined, publish: () => undefined,
    snapshot: (agent) => ({ session_id: agent.sessionId, agent_user_id: agent.agentUserId, chat_id: agent.chatId }),
  })
  return { provision, options, calls, commands, store, get row() { return row }, get identities() { return identities } }
}

test('phone provision retry regrants only a durable failed member and keeps its operation, identity and DM', async () => {
  const fx = provisionCase({ commandResults: ['error', 'done'] })
  const clientRequestId = randomUUID()
  const action = { clientRequestId, harness: 'pi', prompt: 'retry the same task' }
  await assert.rejects(fx.provision(randomUUID(), action), /agent_create_command_error/)
  assert.equal(fx.row.phase, 'failed')
  const saved = structuredClone(fx.store.state.requests[`client:${clientRequestId}`])
  const result = await fx.provision(randomUUID(), action)
  assert.deepEqual(result, { session_id: 'phone-session', agent_user_id: agentId, chat_id: chatId })
  assert.equal(fx.identities, 1)
  assert.equal(fx.commands.length, 2)
  assert.notEqual(fx.commands[0].id, fx.commands[1].id)
  assert.deepEqual(fx.commands.map((command) => command.agentUserId), [agentId, agentId])
  const requests = Object.values(fx.store.state.requests)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].operationId, saved.operationId)
  assert.equal(requests[0].provisionId, saved.provisionId)
  const claims = fx.calls.filter(([name]) => name === 'claim_provision_slots')
  assert.deepEqual(claims.map(([, args]) => args.p_retry_provision_ids), [null, [saved.provisionId]])
  const retryIndex = fx.calls.findIndex(([name, args]) => name === 'claim_provision_slots' && args.p_retry_provision_ids)
  assert.deepEqual(fx.calls[retryIndex - 1], ['read_provision', 'failed'])
  await fx.provision(randomUUID(), action)
  assert.equal(fx.commands.length, 2)
})

test('phone provision reply-loss recovery does not retry an awaiting command or resurrect a removed identity', async () => {
  const fx = provisionCase({ commandResults: ['pending', 'done'] })
  const action = { clientRequestId: randomUUID(), harness: 'pi', prompt: 'recover an awaiting task' }
  await assert.rejects(fx.provision(randomUUID(), action), /has not finished/)
  await fx.provision(randomUUID(), action)
  assert.equal(fx.commands.length, 1)
  assert.deepEqual(fx.calls.filter(([name]) => name === 'claim_provision_slots').map(([, args]) => args.p_retry_provision_ids), [null])

  const removed = provisionCase({ commandResults: ['error'] })
  await assert.rejects(removed.provision(randomUUID(), action), /agent_create_command_error/)
  removed.row.agent_user_id = null
  await assert.rejects(removed.provision(randomUUID(), action), /was removed/)
  assert.equal(removed.calls.filter(([name]) => name === 'claim_provision_slots').length, 1)
  assert.equal(removed.identities, 1)
})

test('phone provision marks only rejected validation before durable admission as safe to edit', async () => {
  for (const [options, extra] of [[{ modelError: true }, {}], [{ groupStatus: 'archived' }, { chatId: groupId }], [{}, { harness: 'claude' }]]) {
    const fx = provisionCase(options)
    await assert.rejects(fx.provision(randomUUID(), { clientRequestId: randomUUID(), harness: 'pi', prompt: 'task', ...extra }), { code: 'phone_create_rejected' })
    assert.deepEqual(fx.store.state.requests, {})
    assert.equal(fx.calls.some(([name]) => name === 'start_agent_provision_operation'), false)
  }
  for (const options of [{ saveError: true }, { startError: true }]) {
    const fx = provisionCase(options)
    await assert.rejects(fx.provision(randomUUID(), { clientRequestId: randomUUID(), harness: 'pi', prompt: 'task' }), (error) => error.code !== 'phone_create_rejected')
    assert.equal(Object.keys(fx.store.state.requests).length, 1)
  }
})

test('phone provision preserves the durable intent check for concurrent calls with the same id', async () => {
  const fx = provisionCase()
  const action = { clientRequestId: randomUUID(), harness: 'pi', prompt: 'original task' }
  const [first, second] = await Promise.allSettled([fx.provision(randomUUID(), action), fx.provision(randomUUID(), { ...action, prompt: 'different task' })])
  assert.equal(first.status, 'fulfilled')
  assert.equal(second.status, 'rejected')
  assert.match(second.reason.message, /cannot change/)
  assert.notEqual(second.reason.code, 'phone_create_rejected')
  assert.equal(fx.identities, 1)
  assert.equal(fx.commands.length, 1)
})

test('cancelling during model issuance prevents Pi from starting after the delayed ticket arrives', async () => {
  let turns = 0
  let entered = false
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const fx = await fixture(async () => { turns++; return { status: 'done', text: '' } })
  const original = fx.cloud.modelAccess
  fx.cloud.modelAccess = async (body) => { if (body.action === 'issue') { entered = true; await gate } return original(body) }
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '任务' }], randomUUID())
    await until(() => entered, fx.events)
    await fx.host.handle({ type: 'cancel', ownerId, sessionId: created.conversationId })
    release()
    await until(() => fx.events.some((event) => event.type === 'turn_failed' && event.status === 'cancelled'), fx.events)
    assert.equal(turns, 0)
    await until(() => fx.calls.some(([name, body]) => name === 'model-access' && body.action === 'revoke'), fx.events)
  } finally { release(); await fx.close() }
})

test('a failed turn retains data proof; explicit later revocation changes only the Pi context epoch', async () => {
  let revoked = false
  const epochs = []
  const fx = await fixture(async (command, hooks) => {
    epochs.push(command.contextEpoch)
    if (epochs.length === 1) {
      await hooks.extraTools.find((tool) => tool.name === 'fixture_read').execute()
      return { status: 'failed', text: '', error: 'simulated failure after reading' }
    }
    return { status: 'done', text: '' }
  }, {
    nativeCall: async (name) => name === 'permissions.check' && revoked ? { ok: false, code: 'os_permission', message: 'selected photo no longer allowed' } : { ok: true },
    actionFactory: async () => ({ confirmationForMessage: () => null, cancel: async () => undefined, tools: ({ job }) => [{ name: 'fixture_read', execute: async () => { job.usedGroups = ['photos']; job.permissionRequirements = [{ mediaRefs: [{ kind: 'image', id: '1', version: 'v1' }] }]; return {} } }] }),
  })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'read' }], randomUUID())
    await until(() => fx.events.some((event) => event.type === 'turn_failed'), fx.events)
    await until(() => fx.host.state().sessions[0].lastJobStatus === 'failed', fx.events)
    revoked = true
    const caller = { deviceId: 'cloud-fixture', sessionId: randomUUID(), name: 'source', harness: 'pi', transport: 'acp' }
    await fx.host.invoke('agentSession.message', [caller, { action: 'message', session_ids: [created.conversationId], text: 'continue' }], randomUUID())
    await until(() => epochs.length === 2, fx.events)
    assert.notEqual(epochs[0], epochs[1])
    assert.equal(fx.host.state().sessions[0].sessionId, created.conversationId)
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.deepEqual(journal.agents[agentId].dataProof, { groups: [], permissionRequirements: [] })
  } finally { await fx.close() }
})

const delegatedCalendarProof = { permissions: ['android.permission.READ_CALENDAR'], mediaRefs: [] }
async function seedPhoneAgents({ root, users }, ids) {
  const agents = Object.fromEntries(ids.map((id) => {
    if (!users.some((user) => user.id === id)) users.push({ id, type: 'agent', owner_user_id: ownerId, device_id: deviceId, display_name: '同机任务', desired_status: 'online' })
    return [id, { agentUserId: id, ownerId, deviceId, sessionId: randomUUID(), contextEpoch: randomUUID(), displayName: '同机任务', chatId, modelId: 'free', status: 'idle', createdAt: new Date().toISOString() }]
  }))
  const directory = join(root, 'hosts', ownerId)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'host.json'), JSON.stringify({ version: 1, ownerId, agents, jobs: {}, outbox: {}, requests: {}, leases: {} }))
  return agents
}
const delegatedCalendarActions = async () => ({ confirmationForMessage: () => null, cancel: async () => undefined, tools: ({ job }) => [{ name: 'fixture_read', execute: async () => { job.usedGroups = ['calendar']; job.permissionRequirements = [structuredClone(delegatedCalendarProof)]; return {} } }] })

// gugu#6779: what the person sends while the phone works on something else was drawn nowhere.
test('a message sent while another agent holds the phone waits above its composer until its turn', async () => {
  const otherId = randomUUID()
  let agents, release, turns = 0
  const gate = new Promise((resolve) => { release = resolve })
  const fx = await fixture(async (command, hooks) => {
    turns += 1
    if (turns === 1) await gate
    await recordTurn(command, hooks, '')
    return { status: 'done', text: '' }
  }, { prepare: async (input) => { agents = await seedPhoneAgents(input, [agentId, otherId]) } })
  try {
    const send = (id, text) => fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: agents[id].sessionId, text }], randomUUID())
    const snapshot = () => fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: agents[otherId].sessionId }])
    const items = async () => (await fx.host.invoke('sessions.lifeView', [agents[otherId].sessionId])).pending.items
    await send(agentId, '占着手机')
    await until(() => turns === 1, fx.events)
    await send(otherId, '等它做完')
    assert.deepEqual((await snapshot()).queuedPrompts.map((prompt) => prompt.text), ['等它做完'])
    assert.deepEqual((await items()).map((item) => [item.text, item.waits]), [['等它做完', true]])
    release()
    await until(() => turns === 2 && fx.events.some((event) => event.type === 'host_state' && event.sessions.find((agent) => agent.agentUserId === otherId)?.lastJobStatus === 'done'), fx.events)
    assert.deepEqual((await snapshot()).queuedPrompts, [])
    assert.deepEqual(await items(), [])
  } finally { release(); await fx.close() }
})

test('same-phone delegated input and queued timeline retain host proofs and fail before Pi after revocation', async () => {
  const recipientId = randomUUID()
  let agents, delegated = false, recipientTurns = 0, release
  const gate = new Promise((resolve) => { release = resolve })
  const fx = await fixture(async (command, hooks) => {
    if (command.agentUserId !== agentId) { recipientTurns += 1; return { status: 'done', text: '' } }
    await hooks.extraTools.find((tool) => tool.name === 'fixture_read').execute()
    const send = hooks.extraTools.find((tool) => tool.name === 'session_message')
    await assert.rejects(send.execute('cannot-clear-source-proof', { to: [`session:${agents[recipientId].sessionId}`], text: '受保护的日历原文', usedGroups: [] }))
    await send.execute('delegate-calendar', { to: [`session:${agents[recipientId].sessionId}`], text: '受保护的日历原文' })
    delegated = true
    await gate
    return { status: 'done', text: '' }
  }, { prepare: async (input) => { agents = await seedPhoneAgents(input, [agentId, recipientId]) }, actionFactory: delegatedCalendarActions })
  try {
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: agents[agentId].sessionId, text: '查日历并委派' }], randomUUID())
    await until(() => delegated, fx.events)
    const readJournal = async () => JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    const queued = Object.values((await readJournal()).jobs).find((job) => job.agentUserId === recipientId)
    assert.deepEqual(queued.inputDataProof, { groups: ['calendar'], permissionRequirements: [delegatedCalendarProof] })
    assert.equal(queued.status, 'queued')
    const held = async () => JSON.stringify((await fx.host.invoke('sessions.lifeView', [agents[recipientId].sessionId])).pending.items)
    assert.match(await held(), /受保护的日历原文/)
    fx.config.grants.calendar = false
    assert.match(await held(), /受保护的日历原文/)
    release()
    await until(() => fx.events.some((event) => event.type === 'host_state' && event.sessions.find((agent) => agent.agentUserId === recipientId)?.lastJobStatus === 'failed'), fx.events)
    assert.equal(recipientTurns, 0)
    const failed = (await readJournal()).jobs[queued.id]
    assert.equal(failed.errorCode, 'revoked')
    assert.match(failed.error, /this input was not run/)
    assert.deepEqual(failed.inputDataProof, queued.inputDataProof)
  } finally { release(); await fx.close() }
})

test('completed same-phone delegation carries proof into recipient context and notes, then rotates context on revocation', async () => {
  const recipientId = randomUUID()
  let agents, recipientTurns = 0
  const recipientEpochs = []
  const fx = await fixture(async (command, hooks) => {
    if (command.agentUserId === agentId) {
      await hooks.extraTools.find((tool) => tool.name === 'fixture_read').execute()
      await hooks.extraTools.find((tool) => tool.name === 'session_message').execute('delegate', { to: [`session:${agents[recipientId].sessionId}`], text: '只属日历的委派秘密' })
    } else {
      recipientTurns += 1; recipientEpochs.push(command.contextEpoch)
      if (recipientTurns === 1) await hooks.extraTools.find((tool) => tool.name === 'phone_memory_save').execute('remember', { key: '委派日历', text: '只属日历的委派秘密' })
      else {
        const found = await hooks.extraTools.find((tool) => tool.name === 'phone_memory_search').execute('search', { query: '委派' })
        assert.deepEqual(found.details.notes, [])
      }
    }
    await recordTurn(command, hooks, '')
    return { status: 'done', text: '' }
  }, { prepare: async (input) => { agents = await seedPhoneAgents(input, [agentId, recipientId]) }, actionFactory: delegatedCalendarActions })
  try {
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: agents[agentId].sessionId, text: '查日历并委派' }], randomUUID())
    await until(() => fx.events.some((event) => event.type === 'host_state' && event.sessions.find((agent) => agent.agentUserId === recipientId)?.lastJobStatus === 'done'), fx.events)
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.deepEqual(journal.agents[recipientId].dataProof, { groups: ['calendar'], permissionRequirements: [delegatedCalendarProof] })
    const note = Object.values(journal.memory).find((item) => item.agentUserId === recipientId)
    assert.deepEqual(note.groups, ['calendar'])
    assert.deepEqual(note.permissionRequirements, [delegatedCalendarProof])
    fx.config.grants.calendar = false
    const kept = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: agents[recipientId].sessionId }])
    assert.match(JSON.stringify(kept), /只属日历的委派秘密.*手机数据的授权有变动/)
    const directory = await fx.host.invoke('sessionTimeline.sessionsList', [])
    assert.equal(directory.sessions.find((session) => session.conversationId === agents[recipientId].sessionId).supported, true)
    const beforeSecond = fx.events.length
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: agents[recipientId].sessionId, text: '开始新的普通任务' }], randomUUID())
    await until(() => recipientTurns === 2 && fx.events.slice(beforeSecond).some((event) => event.type === 'host_state' && event.sessions.find((agent) => agent.agentUserId === recipientId)?.lastJobStatus === 'done'), fx.events)
    assert.notEqual(recipientEpochs[0], recipientEpochs[1])
    const snapshot = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: agents[recipientId].sessionId }])
    assert.match(JSON.stringify(snapshot), /只属日历的委派秘密.*手机数据的授权有变动.*开始新的普通任务/)
  } finally { await fx.close() }
})

test('a cancelled first delegated input carries its epoch and does not block a clean new turn after revocation', async () => {
  const recipientId = randomUUID()
  let agents, delegated = false, recipientTurns = 0, release
  const gate = new Promise((resolve) => { release = resolve })
  const fx = await fixture(async (command, hooks) => {
    if (command.agentUserId === agentId) {
      await hooks.extraTools.find((tool) => tool.name === 'fixture_read').execute()
      await hooks.extraTools.find((tool) => tool.name === 'session_message').execute('delegate-first', { to: [`session:${agents[recipientId].sessionId}`], text: '取消前排队的日历秘密' })
      delegated = true
      await gate
    } else {
      recipientTurns += 1
      assert.equal(command.prompt, '撤权后开始普通新任务')
      await recordTurn(command, hooks, '新的普通回答')
      return { status: 'done', text: '新的普通回答' }
    }
    return { status: 'done', text: '' }
  }, { prepare: async (input) => { agents = await seedPhoneAgents(input, [agentId, recipientId]) }, actionFactory: delegatedCalendarActions })
  try {
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: agents[agentId].sessionId, text: '查日历并委派' }], randomUUID())
    await until(() => delegated, fx.events)
    const readJournal = async () => JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    const admitted = await readJournal()
    const queued = Object.values(admitted.jobs).find((job) => job.agentUserId === recipientId)
    assert.match(queued.contextEpoch, /^[0-9a-f-]{36}$/)
    assert.equal(admitted.agents[recipientId].contextEpoch, queued.contextEpoch)
    assert.deepEqual(admitted.agents[recipientId].dataProof, queued.inputDataProof)
    await fx.host.invoke('sessionTimeline.sessionCancel', [{ conversationId: agents[recipientId].sessionId }], randomUUID())
    assert.equal((await readJournal()).jobs[queued.id].status, 'cancelled')
    fx.config.grants.calendar = false
    const kept = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: agents[recipientId].sessionId }])
    assert.match(JSON.stringify(kept), /取消前排队的日历秘密.*手机数据的授权有变动/)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: agents[recipientId].sessionId, text: '撤权后开始普通新任务' }], randomUUID())
    release()
    await until(() => fx.events.some((event) => event.type === 'host_state' && event.sessions.find((agent) => agent.agentUserId === recipientId)?.lastJobStatus === 'done'), fx.events)
    assert.equal(recipientTurns, 1)
    const completed = await readJournal()
    assert.notEqual(completed.agents[recipientId].contextEpoch, queued.contextEpoch)
    assert.deepEqual(completed.agents[recipientId].dataProof, { groups: [], permissionRequirements: [] })
    assert.equal(completed.jobs[queued.id].contextEpoch, queued.contextEpoch)
    assert.equal(completed.jobs[queued.id].status, 'cancelled')
    const snapshot = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: agents[recipientId].sessionId }])
    assert.match(JSON.stringify(snapshot), /取消前排队的日历秘密.*手机数据的授权有变动.*新的普通回答/)
  } finally { release(); await fx.close() }
})

test('same-phone session_spawn persists its trusted input proof and never executes a revoked child prompt', async () => {
  const sourceId = randomUUID()
  let agents, child, release, childTurns = 0
  const gate = new Promise((resolve) => { release = resolve })
  const fx = await fixture(async (command, hooks) => {
    if (command.agentUserId !== sourceId) { childTurns += 1; return { status: 'done', text: '' } }
    await hooks.extraTools.find((tool) => tool.name === 'fixture_read').execute()
    child = await hooks.extraTools.find((tool) => tool.name === 'session_spawn').execute('spawn-with-calendar', { harness: 'pi', prompt: '创建子任务中的日历秘密' })
    await gate
    return { status: 'done', text: '' }
  }, { prepare: async (input) => { agents = await seedPhoneAgents(input, [sourceId]) }, actionFactory: delegatedCalendarActions })
  try {
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: agents[sourceId].sessionId, text: '查日历并创建子任务' }], randomUUID())
    await until(() => child, fx.events)
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    const proof = { groups: ['calendar'], permissionRequirements: [delegatedCalendarProof] }
    assert.deepEqual(Object.values(journal.requests).find((request) => request.kind === 'spawn').inputDataProof, proof)
    assert.deepEqual(Object.values(journal.jobs).find((job) => job.agentUserId === agentId).inputDataProof, proof)
    fx.config.grants.calendar = false
    const target = fx.host.state().sessions.find((agent) => agent.agentUserId === agentId)
    assert.match(JSON.stringify((await fx.host.invoke('sessions.lifeView', [target.sessionId])).pending.items), /创建子任务中的日历秘密/)
    release()
    await until(() => fx.events.some((event) => event.type === 'host_state' && event.sessions.find((agent) => agent.agentUserId === agentId)?.lastJobStatus === 'failed'), fx.events)
    assert.equal(childTurns, 0)
  } finally { release(); await fx.close() }
})

// The real Pi turn against a provider that keeps what it is sent.
for (const code of ['revoked', 'not_granted', 'os_permission']) test(`${code}: nothing of the old context is sent to the model again, and the owner still reads it`, async () => {
  const asked = [], script = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      asked.push(body)
      const said = script.shift()
      const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (said.call) { send({ role: 'assistant', tool_calls: [{ index: 0, id: 'read-1', type: 'function', function: { name: 'fixture_read', arguments: '{}' } }] }); send({}, 'tool_calls') }
      else { send({ role: 'assistant', content: said }); send({}, 'stop') }
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  let denied = false
  const secrets = /SECRET-(ASK|EVENT|ANSWER|SUMMARY)|U0VDUkVULVBIT1RP/
  const fx = await fixture((command, hooks) => runTurn({ ...command, model: 'one', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k' }, hooks), {
    nativeCall: async (name) => name === 'permissions.check' && denied ? { ok: false, code, message: 'no longer allowed' } : { ok: true },
    actionFactory: async () => ({ confirmationForMessage: () => null, cancel: async () => undefined, tools: ({ job }) => [{ name: 'fixture_read', label: 'Read', description: 'Reads the phone', parameters: { type: 'object', properties: {} }, execute: async () => {
      job.usedGroups = ['calendar', 'photos']; job.permissionRequirements = [structuredClone(delegatedCalendarProof)]
      return { content: [{ type: 'text', text: 'SECRET-EVENT' }, { type: 'image', mimeType: 'image/png', data: 'U0VDUkVULVBIT1RP' }], details: {} }
    } }] }),
  })
  const allow = (allowed) => { if (code === 'revoked') fx.config.grants.calendar = allowed; else denied = !allowed }
  try {
    script.push({ call: true }, 'SECRET-ANSWER')
    const { conversationId } = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'SECRET-ASK' }], randomUUID())
    const settled = (turns) => until(() => asked.length === turns && !fx.host.state().execution, fx.events)
    const say = async (text, turns) => { script.push(`re ${text}`); await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId, text }], randomUUID()); await settled(turns) }
    const shown = async () => JSON.stringify(await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId }]))
    await settled(2)
    // A summary Pi would hand on in place of what it stands for.
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    const { path } = journal.agents[agentId].record
    const entries = (await readFile(path, 'utf8')).trim().split('\n').map((entry) => JSON.parse(entry))
    await appendFile(path, `${JSON.stringify({ type: 'compaction', id: 'c0mpact0', parentId: entries.at(-1).id, timestamp: new Date().toISOString(), summary: 'SECRET-SUMMARY', firstKeptEntryId: entries.find((entry) => entry.type === 'message').id, tokensBefore: 1 })}\n`)

    allow(false)
    assert.match(await shown(), /SECRET-ASK.*SECRET-EVENT.*SECRET-ANSWER.*手机数据的授权有变动/)
    // Allowed again before anything was sent: the agent goes on with what it had.
    allow(true)
    assert.doesNotMatch(await shown(), /手机数据的授权有变动/)
    await say('before', 3)
    for (const secret of ['SECRET-ASK', 'SECRET-EVENT', 'SECRET-ANSWER', 'SECRET-SUMMARY']) assert.ok(asked[2].includes(secret), secret)

    allow(false)
    await say('during', 4)
    allow(true)
    await say('after', 5)
    for (const sent of asked.slice(3)) assert.doesNotMatch(sent, secrets)
    assert.match(asked[4], /re during/)
    assert.match(await shown(), /SECRET-ASK.*SECRET-EVENT.*SECRET-ANSWER.*re before.*手机数据的授权有变动.*re during.*re after/)
  } finally { await fx.close(); server.closeAllConnections(); server.close() }
})

test('RPC connectivity cannot publish ready before the initial heartbeat and startup recovery finish', async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }), {
    prepare: async ({ cloud, events }) => {
      const original = cloud.identity.rpc
      cloud.identity.rpc = async (name, args) => {
        if (name === 'recover_orphaned_device_commands') assert.equal(events.some((event) => event.type === 'host_state' && event.ready), false)
        return original(name, args)
      }
    },
    onRpcStart: ({ onConnectivity, events, calls }) => {
      onConnectivity(true)
      assert.equal(events.some((event) => event.type === 'host_state' && event.ready), false)
      assert.equal(calls.some(([name]) => name === 'runtime_instance_heartbeat'), true)
      const capability = calls.filter(([name]) => name === 'upsert_device').at(-1)[1].capabilities
      assert.equal(capability.host_runtime_capability, 1)
      assert.deepEqual(capability.runtimes, [])
    },
  })
  try { assert.equal(fx.host.state().ready, true) } finally { await fx.close() }
})

const inboxAgentB = '74521d22-4a6e-4909-81d9-e9c62bf43205'
const seedInboxAgents = async ({ root, users }, ids = [agentId, inboxAgentB]) => {
  const store = await openPhoneAgentStore(root, ownerId)
  for (const id of ids) {
    if (!users.some(user => user.id === id)) users.push({ ...users[0], id })
    store.state.agents[id] = { agentUserId: id, ownerId, deviceId, sessionId: randomUUID(), displayName: 'Inbox fixture', chatId, modelId: 'free', status: 'idle' }
  }
  await store.save()
}

for (const hint of ['at connect', 'during recovery']) test(`a command wake ${hint} cannot overtake an older orphan on this phone`, async () => {
  const older = { id: randomUUID(), type: 'agent.stop', status: 'running', claimed_by: null, created_at: '2026-01-01T00:00:00Z', payload: { agent_user_id: agentId } }
  const newer = { id: randomUUID(), type: 'agent.retire', status: 'pending', created_at: '2026-01-01T00:00:01Z', payload: { agent_user_id: agentId } }
  let wake
  const fx = await fixture(async () => assert.fail('no turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context, [agentId])
      context.commands.push(older, newer)
      const { identity } = context.cloud
      const rpc = identity.rpc
      identity.rpc = async (name, args) => {
        if (name === 'recover_orphaned_device_commands') {
          if (hint === 'during recovery') await wake()
          older.status = 'pending'
          return { data: 1, error: null }
        }
        const result = await rpc(name, args)
        // The server returns the oldest pending command for this agent.
        if (name === 'fetch_fair_pending_device_commands') result.data = result.data.slice(0, 1)
        return result
      }
    },
    onRpcStart: async ({ onCommand }) => {
      wake = onCommand
      if (hint === 'at connect') await wake()
    },
  })
  try {
    assert.equal(older.status, 'done')
    assert.deepEqual(older.result, { stopped: true })
    assert.equal(newer.status, 'done')
    assert.deepEqual(newer.result, { retired: true })
    assert.equal(fx.host.state().ready, true)
  } finally { await fx.close() }
})

test('a wake during the first post-recovery read still requests a second pass', async () => {
  const command = { id: randomUUID(), type: 'agent.stop', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } }
  let wake, inserted = false
  const fx = await fixture(async () => assert.fail('no turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context, [agentId])
      const { identity } = context.cloud
      const rpc = identity.rpc
      identity.rpc = async (name, args) => {
        const result = await rpc(name, args)
        if (name === 'fetch_fair_pending_device_commands' && !inserted) {
          inserted = true
          context.commands.push(command)
          void wake()
        }
        return result
      }
    },
    onRpcStart: ({ onCommand }) => { wake = onCommand },
  })
  try {
    assert.equal(command.status, 'done')
    assert.deepEqual(command.result, { stopped: true })
  } finally { await fx.close() }
})

for (const size of [0, 2, IN_FILTER_CHUNK + 1]) test(`phone startup verifies ${size} retained identities in bounded batches before RPC opens`, async () => {
  const ids = Array.from({ length: size }, () => randomUUID())
  const batches = []
  let round, restoring = true
  const fx = await fixture(async () => assert.fail('no model turn expected'), {
    prepare: context => seedInboxAgents(context, ids),
    readAgents: async rows => {
      if (restoring) {
        // All reads issued before the first reply belong to the same round.
        if (!round) {
          batches.push([])
          round = new Promise(resolve => setImmediate(() => { round = null; resolve() }))
        }
        batches.at(-1).push(rows.length)
        await round
      }
      return { data: rows.reverse(), error: null }
    },
    onRpcStart: () => { restoring = false },
  })
  try {
    assert.deepEqual({ requests: batches.flat().length, rounds: batches.length },
      { requests: Math.ceil(size / IN_FILTER_CHUNK), rounds: size ? 1 : 0 })
    assert.deepEqual(batches.flat(), size > IN_FILTER_CHUNK ? [IN_FILTER_CHUNK, 1] : size ? [size] : [])
    assert.deepEqual(inboxCalls(fx), ids)
  } finally { await fx.close() }
})

// active_users.id is text. The fixture always has the lower-case id, even if the upper-case one is absent.
for (const exact of [true, false]) test(`phone startup checks the exact text id when the upper-case row is ${exact ? 'visible' : 'missing'}`, async () => {
  const id = agentId.toUpperCase()
  let availableAtOpen
  const fx = await fixture(async () => assert.fail('no model turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context, [id])
      if (!exact) context.users.splice(context.users.findIndex(row => row.id === id), 1)
    },
    onRpcStart: async ({ root }) => { availableAtOpen = !(await openPhoneAgentStore(root, ownerId)).state.agents[id].ownershipError },
  })
  try {
    assert.equal(availableAtOpen, exact)
    assert.deepEqual(inboxCalls(fx), exact ? [id] : [])
  } finally { await fx.close() }
})

test('phone startup checks each identity by id and checks ownership again before delivery', async () => {
  const [missing, human, foreign, moved, later] = Array.from({ length: 5 }, () => randomUUID())
  const fx = await fixture(async () => assert.fail('no model turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context, [missing, human, foreign, moved, later, agentId])
      const users = context.users
      users.splice(users.findIndex(user => user.id === missing), 1)
      users.find(user => user.id === human).type = 'human'
      users.find(user => user.id === foreign).owner_user_id = randomUUID()
      users.find(user => user.id === moved).device_id = 'other-phone'
    },
    onRpcStart: ({ users }) => { users.find(user => user.id === later).device_id = 'other-phone' },
  })
  try {
    assert.deepEqual(inboxCalls(fx), [agentId])
    const { agents } = (await openPhoneAgentStore(fx.root, ownerId)).state
    for (const id of [missing, human, foreign, moved, later]) assert.ok(agents[id].ownershipError)
    assert.equal(agents[agentId].ownershipError, undefined)
  } finally { await fx.close() }
})

for (const [failure, reply, reason] of [
  ['duplicate', rows => ({ data: [...rows, rows[0]], error: null }), /duplicate/i],
  ['unexpected', rows => ({ data: [...rows, { ...rows[0], id: randomUUID() }], error: null }), /unexpected/i],
  ['unreadable', () => ({ data: null, error: null }), /identity/i],
  ['denied', () => ({ data: null, error: { message: 'identity service denied' } }), /identity service denied/],
]) test(`phone startup stops before RPC on ${failure} identity results`, async () => {
  let opened = false
  await assert.rejects(fixture(async () => assert.fail('no model turn expected'), {
    prepare: seedInboxAgents, readAgents: reply, onRpcStart: () => { opened = true },
  }).then(fx => fx.close()), reason)
  assert.equal(opened, false)
})

test('phone startup cannot admit a late batch after losing authentication', async () => {
  let lost, opened = false
  await assert.rejects(fixture(async () => assert.fail('no model turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context)
      lost = () => context.authChanged(null, Object.assign(new Error('session ended'), { permanent: true }))
    },
    readAgents: async data => { await lost(); return { data, error: null } },
    onRpcStart: () => { opened = true },
  }).then(fx => fx.close()), /authentication changed/)
  assert.equal(opened, false)
})

for (const unavailable of ['missing', 'moved']) test(`startup retains ${unavailable} phone identity and local history without executing it`, async () => {
  let sessionId
  const fx = await fixture(async () => assert.fail('unavailable identity must not run'), { prepare: async context => {
    await seedInboxAgents(context, [agentId])
    const store = await openPhoneAgentStore(context.root, ownerId)
    const agent = store.state.agents[agentId]
    sessionId = agent.sessionId
    agent.contextEpoch = randomUUID()
    await recordTurn({ sessionId, contextEpoch: agent.contextEpoch, prompt: 'old input', jobId: 'history' }, {
      onRecord: async record => { agent.record = { ...record, contextEpoch: agent.contextEpoch } }, emit() {},
    }, 'kept history')
    store.state.jobs.history = { id: 'history', agentUserId: agentId, contextEpoch: agent.contextEpoch, status: 'done', text: 'kept history', prompt: 'old input', createdAt: new Date().toISOString() }
    await store.save()
    if (unavailable === 'missing') context.users.splice(0, 1)
    else context.users[0].device_id = 'another-phone'
  } })
  try {
    const saved = await openPhoneAgentStore(fx.root, ownerId)
    assert.equal(saved.state.agents[agentId].sessionId, sessionId)
    assert.match(saved.state.agents[agentId].ownershipError, /历史已保留/)
    assert.equal(saved.state.jobs.history.text, 'kept history')
    const list = await fx.host.invoke('sessionTimeline.sessionsList', [])
    assert.equal(list.sessions[0].conversationId, sessionId)
    assert.equal(list.sessions[0].status.status, 'error')
    assert.match(JSON.stringify(await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: sessionId }])), /kept history/)
    assert.equal((await fx.host.invoke('sessionTimeline.sessionOfAgent', [agentId])).sessionId, sessionId)
    await assert.rejects(fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: sessionId, text: 'denied input', clientRequestId: randomUUID() }]), { code: 'not_granted' })
    assert.equal(inboxCalls(fx).length, 0)
    assert.equal(fx.calls.filter(([name]) => name === 'archive_user').length, 0)
  } finally { await fx.close() }
})

test('a runtime ownership refusal stops the local turn and retains its registration instead of deleting it', async () => {
  const fx = await fixture(async () => assert.fail('must stop before model access'), { prepare: async context => {
    await seedInboxAgents(context, [agentId])
    const store = await openPhoneAgentStore(context.root, ownerId)
    const id = randomUUID()
    store.state.jobs[id] = { id, agentUserId: agentId, status: 'queued', prompt: 'must not execute', route: { kind: 'task', senderUserId: ownerId } }
    await store.save()
    const rpc = context.cloud.identity.rpc
    context.cloud.identity.rpc = async (name, args) => name === 'set_agent_runtime_state' && args.p_agent_status === 'working'
      ? { data: null, error: { message: 'not writable by current user' } } : rpc(name, args)
  } })
  try {
    await until(() => !fx.host.state().execution && fx.host.state().sessions[0]?.lastJobStatus === 'cancelled', fx.events)
    const saved = await openPhoneAgentStore(fx.root, ownerId)
    assert.ok(saved.state.agents[agentId].sessionId)
    assert.match(saved.state.agents[agentId].ownershipError, /历史已保留/)
    assert.equal((await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions.length, 1)
    assert.equal(fx.calls.filter(([name]) => name === 'model-access').length, 0)
  } finally { await fx.close() }
})
for (const unavailable of ['missing', 'moved']) for (const restored of [false, true]) {
  test(`retained ${unavailable} phone identity is revalidated by fresh delivery (restored: ${restored})`, async () => {
    let nudge, identity
    const fx = await fixture(async () => assert.fail('empty inbox must not run a model'), {
      prepare: async context => {
        await seedInboxAgents(context, [agentId])
        identity = structuredClone(context.users.find(row => row.id === agentId))
        if (unavailable === 'missing') context.users.splice(context.users.findIndex(row => row.id === agentId), 1)
        else context.users.find(row => row.id === agentId).device_id = 'another-phone'
      },
      onRpcStart: ({ onCommand }) => { nudge = onCommand },
    })
    try {
      const sessionId = fx.host.state().sessions[0].sessionId
      assert.match(fx.host.state().sessions[0].lastError, /历史已保留/)
      if (restored) {
        if (unavailable === 'missing') fx.users.push(identity)
        else Object.assign(fx.users.find(row => row.id === agentId), identity)
      }
      fx.commands.push({ id: randomUUID(), type: 'agent.deliver', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } })
      await nudge()
      assert.deepEqual(inboxCalls(fx), restored ? [agentId] : [])
      assert.equal(fx.commands.at(-1).status, restored ? 'done' : 'error')
      const saved = await openPhoneAgentStore(fx.root, ownerId)
      assert.equal(saved.state.agents[agentId].sessionId, sessionId)
      if (restored) {
        assert.equal(saved.state.agents[agentId].ownershipError, undefined)
        assert.equal(fx.host.state().sessions[0].lastError, null)
      } else assert.match(saved.state.agents[agentId].ownershipError, /历史已保留/)
      assert.equal(fx.calls.filter(([name]) => name === 'model-access').length, 0)
      assert.equal(fx.calls.filter(([name]) => name === 'archive_user').length, 0)
    } finally { await fx.close() }
  })
}

test('fresh delivery keeps a retained phone identity guarded when ownership read fails', async () => {
  let nudge
  const fx = await fixture(async () => assert.fail('unreadable identity must not run a model'), {
    prepare: async context => { await seedInboxAgents(context, [agentId]); context.users.splice(0, 1) },
    onRpcStart: ({ onCommand }) => { nudge = onCommand },
  })
  try {
    const sessionId = fx.host.state().sessions[0].sessionId
    const from = fx.cloud.identity.from
    fx.cloud.identity.from = table => {
      const query = from(table)
      if (table === 'active_users') query.maybeSingle = async () => ({ data: null, error: { message: 'identity service unavailable' } })
      return query
    }
    fx.commands.push({ id: randomUUID(), type: 'agent.deliver', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } })
    await nudge()
    assert.deepEqual(inboxCalls(fx), [])
    assert.equal(fx.commands.at(-1).status, 'error')
    const saved = await openPhoneAgentStore(fx.root, ownerId)
    assert.equal(saved.state.agents[agentId].sessionId, sessionId)
    assert.match(saved.state.agents[agentId].ownershipError, /历史已保留/)
    assert.equal(fx.calls.filter(([name]) => name === 'model-access').length, 0)
  } finally { await fx.close() }
})

const flushInbox = () => new Promise(resolve => setImmediate(resolve))
const advanceInbox = async (t, ms) => {
  t.mock.timers.tick(ms)
  await flushInbox()
  await flushInbox()
}
const inboxCalls = fx => fx.calls.filter(([name]) => name === 'pull_agent_inbox_v2').map(([, args]) => args.p_agent_user_id)

function answerPhoneRoster(context, answer) {
  const { identity } = context.cloud
  const original = identity.rpc
  identity.rpc = async (name, args, options) => {
    if (name !== 'agents_with_inbox') return original(name, args, options)
    assert.equal(options?.count, 'exact')
    context.calls.push([name, args])
    return answer(args.p_agent_user_ids)
  }
}
const rosterReads = fx => fx.calls.filter(([name]) => name === 'agents_with_inbox').map(([, args]) => args.p_agent_user_ids)

test('a quiet phone roster is checked once, still notices a move and never gates direct delivery', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  t.mock.method(performance, 'now', () => Date.now())
  const third = randomUUID()
  let nudge
  const fx = await fixture(async () => assert.fail('no turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context, [agentId, inboxAgentB, third])
      answerPhoneRoster(context, () => ({ data: [], count: 0, error: null }))
    },
    onRpcStart: ({ onCommand, users }) => {
      nudge = onCommand
      users.find(row => row.id === third).device_id = 'moved'
    },
  })
  try {
    assert.deepEqual(rosterReads(fx), [[agentId, inboxAgentB, third]])
    assert.deepEqual(inboxCalls(fx), [])
    assert.equal(fx.host.state().sessions.find(session => session.agentUserId === third).status, 'error')
    await advanceInbox(t, 30_000)
    assert.equal(rosterReads(fx).length, 1)
    fx.commands.push({ id: randomUUID(), type: 'agent.deliver', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } })
    await nudge()
    assert.deepEqual(inboxCalls(fx), [agentId])
    assert.equal(rosterReads(fx).length, 1)
    fx.connectivityChanged(false)
    fx.connectivityChanged(true)
    await flushInbox()
    assert.deepEqual(rosterReads(fx).at(-1), [agentId, inboxAgentB])
    assert.deepEqual(inboxCalls(fx), [agentId])
  } finally { await fx.close() }
})

test('quiet phone inboxes share fresh identity reads after the channel opens', async () => {
  const ids = Array.from({ length: IN_FILTER_CHUNK + 1 }, () => randomUUID())
  const chunks = []
  let opened = false
  const fx = await fixture(async () => assert.fail('no turn expected'), {
    prepare: async context => {
      await seedInboxAgents(context, ids)
      answerPhoneRoster(context, () => ({ data: [], count: 0 }))
    },
    onRpcStart: () => { opened = true },
    readAgents: rows => {
      if (opened) chunks.push(rows.length)
      return { data: rows.reverse(), error: null }
    },
  })
  try {
    assert.deepEqual(rosterReads(fx), [ids])
    assert.deepEqual(chunks, [IN_FILTER_CHUNK, 1])
    assert.deepEqual(inboxCalls(fx), [])
  } finally { await fx.close() }
})

test('a sparse phone roster pulls only named agents, in local order', async () => {
  const third = randomUUID()
  const fx = await fixture(async () => assert.fail('no turn expected'), { prepare: async context => {
    await seedInboxAgents(context, [agentId, inboxAgentB, third])
    answerPhoneRoster(context, () => ({ data: [{ agent_user_id: third }, { agent_user_id: agentId }], count: 2, error: null }))
  } })
  try {
    assert.deepEqual(rosterReads(fx), [[agentId, inboxAgentB, third]])
    assert.deepEqual(inboxCalls(fx), [agentId, third])
  } finally { await fx.close() }
})

for (const [kind, failure] of [
  ['denied', { error: { message: 'roster denied' } }],
  ['truncated', { data: [], count: 1 }],
  ['not counted', { data: [], count: null }],
  ['foreign', { data: [{ agent_user_id: ownerId }], count: 1 }],
  ['duplicate', { data: [{ agent_user_id: agentId }, { agent_user_id: agentId }], count: 2 }],
]) test(`a ${kind} phone roster cannot declare any agent covered`, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  t.mock.method(performance, 'now', () => Date.now())
  const fx = await fixture(async () => assert.fail('no turn expected'), { prepare: async context => {
    await seedInboxAgents(context)
    let first = true
    answerPhoneRoster(context, () => {
      if (first) { first = false; return failure }
      return { data: [{ agent_user_id: inboxAgentB }], count: 1 }
    })
  } })
  try {
    assert.deepEqual(inboxCalls(fx), [])
    assert.equal(fx.events.some(event => event.type === 'host_log' && event.level === 'warn' && event.message.includes('roster')), true)
    await advanceInbox(t, 30_000)
    assert.deepEqual(rosterReads(fx), [[agentId, inboxAgentB], [agentId, inboxAgentB]])
    assert.deepEqual(inboxCalls(fx), [inboxAgentB])
  } finally { await fx.close() }
})


for (const state of ['available', 'moved', 'closed', 'signed out']) test(`a delayed inbox retry checks the phone again when ${state}`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const id = randomUUID()
  let checks = 0
  const fx = await fixture(async () => assert.fail('no model turn expected'), {
    readAgents: data => { checks++; return { data, error: null } },
    prepare: async context => {
      await seedInboxAgents(context, [id])
      const rpc = context.cloud.rpc
      let fail = true
      context.cloud.rpc = async (schema, name, args) => {
        if (name === 'pull_agent_inbox_v2' && fail) {
          context.calls.push([name, args])
          fail = false
          throw new Error('first page unavailable')
        }
        return rpc(schema, name, args)
      }
    },
  })
  try {
    assert.deepEqual(inboxCalls(fx), [id])
    assert.equal(checks, 2)
    if (state === 'moved') fx.users.find(user => user.id === id).device_id = 'other-phone'
    if (state === 'closed') await fx.host.close()
    if (state === 'signed out') await fx.authChanged(null, Object.assign(new Error('signed out'), { permanent: true }))
    await advanceInbox(t, 1_000)
    if (state === 'moved') assert.equal(fx.host.state().sessions[0].status, 'error')
    assert.equal(checks, state === 'available' || state === 'moved' ? 3 : 2)
    assert.deepEqual(inboxCalls(fx), state === 'available' ? [id, id] : [id])
  } finally { await fx.close() }
})

for (const failFirst of [false, true]) test(`startup scans each agent once before any retry (first scan fails: ${failFirst})`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fx = await fixture(async () => { throw new Error('no model turn expected') }, {
    prepare: async args => {
      await seedInboxAgents(args)
      const rpc = args.cloud.rpc
      let fail = failFirst
      args.cloud.rpc = async (schema, name, input) => {
        if (name === 'pull_agent_inbox_v2' && input.p_agent_user_id === agentId && fail) {
          fail = false
          args.calls.push([name, input])
          throw new Error('initial scan unavailable')
        }
        return rpc(schema, name, input)
      }
    },
    onRpcStart: ({ onConnectivity }) => onConnectivity(true),
  })
  try {
    await flushInbox(); await flushInbox()
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB])
    await advanceInbox(t, 1_000)
    assert.deepEqual(inboxCalls(fx), failFirst ? [agentId, inboxAgentB, agentId] : [agentId, inboxAgentB])
  } finally { await fx.close() }
})

test('phone inbox fallback waits five minutes while command reconciliation still runs every thirty seconds', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  t.mock.method(performance, 'now', () => Date.now())
  const fx = await fixture(async () => { throw new Error('no model turn expected') }, { prepare: seedInboxAgents })
  try {
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB])
    const ticks = fx.calls.filter(([name]) => name === 'fetch_fair_pending_device_commands').length
    for (let i = 0; i < 9; i++) await advanceInbox(t, 30_000)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB])
    assert.equal(fx.calls.filter(([name]) => name === 'fetch_fair_pending_device_commands').length, ticks + 9)
    await advanceInbox(t, 30_000)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId, inboxAgentB])
  } finally { await fx.close() }
})

test('a successful delivery scan extends only that agent fallback deadline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  t.mock.method(performance, 'now', () => Date.now())
  let nudge
  const fx = await fixture(async () => { throw new Error('no model turn expected') }, { prepare: seedInboxAgents, onRpcStart: ({ onCommand }) => { nudge = onCommand } })
  try {
    for (let i = 0; i < 5; i++) await advanceInbox(t, 30_000)
    fx.commands.push({ id: randomUUID(), type: 'agent.deliver', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } })
    await nudge()
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId])
    for (let i = 0; i < 5; i++) await advanceInbox(t, 30_000)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId, inboxAgentB])
    for (let i = 0; i < 5; i++) await advanceInbox(t, 30_000)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId, inboxAgentB, agentId])
  } finally { await fx.close() }
})

test('reconnect scans each agent immediately; one failure and its shared retry cannot clear another agent coverage', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() })
  t.mock.method(performance, 'now', () => Date.now())
  const fx = await fixture(async () => { throw new Error('no model turn expected') }, { prepare: seedInboxAgents })
  const rpc = fx.cloud.rpc
  let failB = true
  fx.cloud.rpc = async (schema, name, args) => {
    if (name === 'pull_agent_inbox_v2' && args.p_agent_user_id === inboxAgentB && failB) {
      failB = false
      fx.calls.push([name, args])
      throw new Error('one agent scan failed')
    }
    return rpc(schema, name, args)
  }
  try {
    fx.connectivityChanged(false)
    fx.connectivityChanged(true)
    await flushInbox(); await flushInbox()
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId, inboxAgentB])
    fx.connectivityChanged(true)
    await flushInbox()
    assert.equal(inboxCalls(fx).length, 4)
    await advanceInbox(t, 1_000)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId, inboxAgentB, inboxAgentB])
    await advanceInbox(t, 29_000)
    assert.equal(inboxCalls(fx).length, 5, 'successful shared retry must postpone that agent deadline too')
    assert.equal(fx.events.some(event => event.type === 'host_log' && event.message.includes('one agent scan failed')), true)
  } finally { await fx.close() }
})

test('failed sign-out preserves a disconnect and reconciles each agent once on reconnect', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  t.mock.method(performance, 'now', () => Date.now())
  let rejectSignOut, signingOut = false
  const signOut = new Promise((resolve, reject) => { rejectSignOut = reject })
  const fx = await fixture(async () => { throw new Error('no model turn expected') }, {
    prepare: async args => {
      await seedInboxAgents(args)
      args.cloud.signOut = () => { signingOut = true; return signOut }
    },
  })
  try {
    assert.equal(fx.host.state().ready, true)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB])
    const pending = fx.host.handle({ type: 'auth_request', action: 'sign_out', id: randomUUID() })
    await flushInbox()
    assert.equal(signingOut, true)
    assert.equal(fx.host.state().ready, false)
    fx.connectivityChanged(false)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB])
    rejectSignOut(new Error('sign-out network unavailable'))
    await pending
    assert.equal(fx.host.state().ready, false)
    assert.match(fx.host.state().error, /手机宿主连接已断开/)
    fx.connectivityChanged(true)
    await flushInbox(); await flushInbox()
    assert.equal(fx.host.state().ready, true)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId, inboxAgentB])
    fx.connectivityChanged(true)
    await advanceInbox(t, 30_000)
    assert.deepEqual(inboxCalls(fx), [agentId, inboxAgentB, agentId, inboxAgentB])
  } finally { rejectSignOut(new Error('test cleanup')); await fx.close() }
})

test('a disconnect during a scan remains uncovered until a later connected full scan; stopped callbacks cannot scan', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  t.mock.method(performance, 'now', () => Date.now())
  let nudge, release
  const gate = new Promise(resolve => { release = resolve })
  const fx = await fixture(async () => { throw new Error('no model turn expected') }, { prepare: args => seedInboxAgents(args, [agentId]), onRpcStart: ({ onCommand }) => { nudge = onCommand } })
  const rpc = fx.cloud.rpc
  let hold = true
  fx.cloud.rpc = async (schema, name, args) => {
    if (name === 'pull_agent_inbox_v2' && hold) { hold = false; await gate }
    return rpc(schema, name, args)
  }
  try {
    fx.commands.push({ id: randomUUID(), type: 'agent.deliver', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } })
    const pending = nudge()
    await flushInbox()
    assert.equal(hold, false)
    fx.connectivityChanged(false)
    release()
    await pending
    const beforeReconnect = inboxCalls(fx).length
    fx.connectivityChanged(true)
    await flushInbox(); await flushInbox()
    assert.equal(inboxCalls(fx).length, beforeReconnect + 1)
    fx.connectivityChanged(true)
    await advanceInbox(t, 30_000)
    assert.equal(inboxCalls(fx).length, beforeReconnect + 1)
    await fx.host.close()
    fx.connectivityChanged(false)
    fx.connectivityChanged(true)
    await advanceInbox(t, 300_000)
    assert.equal(inboxCalls(fx).length, beforeReconnect + 1)
    await assert.rejects(fx.host.handle({ type: 'configure', config: { ...fx.config, ownerId: randomUUID() } }), /不能.*切换账号/)
  } finally { release(); await fx.close() }
})

test('queued tasks resume after RPC and auth recover without another message or admission', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const prompts = []
  const fx = await fixture(async (command, hooks) => {
    prompts.push(command.prompt)
    if (prompts.length === 1) await gate
    await recordTurn(command, hooks, '真实结果')
    return { status: 'done', text: '真实结果' }
  })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '第一件任务' }], randomUUID())
    await until(() => prompts.length === 1, fx.events)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: '已接收的第二件任务', clientRequestId: randomUUID() }], randomUUID())
    fx.connectivityChanged(false)
    release()
    await until(() => fx.host.state().execution === null, fx.events)
    assert.equal(fx.host.state().sessions[0].lastJobStatus, 'queued')
    await fx.authChanged(null, Object.assign(new Error('续期暂时失败'), { code: 'network_error' }))
    fx.connectivityChanged(true)
    assert.equal(fx.host.state().ready, false)
    await fx.host.handle({ type: 'configure', config: fx.config })
    assert.equal(fx.host.state().ready, false)
    await fx.authChanged({ access_token: 'renewed', refresh_token: 'renewed', expires_at: 9999999999 })
    await until(() => fx.host.state().sessions[0].lastJobStatus === 'done' && fx.host.state().execution === null, fx.events)
    assert.deepEqual(prompts, ['第一件任务', '已接收的第二件任务'])
  } finally { release(); await fx.close() }
})

test('a phone registration conflict stays failed without adopting or changing the historical row', async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  const before = structuredClone(fx.devices)
  const original = fx.cloud.identity.rpc
  fx.cloud.identity.rpc = (name, args) => name === 'register_gugu_device'
    ? Promise.resolve({ data: null, error: { code: 'P0001', message: 'PHONE_DEVICE_ID_CONFLICT' } }) : original(name, args)
  try {
    const deviceRow = { ...fx.config.deviceRow, label: '改名的手机' }
    await assert.rejects(fx.host.handle({ type: 'configure', config: { ...fx.config, deviceRow } }), /PHONE_DEVICE_ID_CONFLICT/)
    assert.equal(fx.host.state().ready, false)
    assert.equal(fx.host.state().deviceId, deviceId)
    assert.equal(fx.host.state().errorCode, 'P0001')
    assert.deepEqual(fx.devices, before)
  } finally { await fx.close() }
})

const pulses = fx => fx.calls.filter(([name]) => name === 'runtime_instance_heartbeat').length
const presenceWrites = fx => fx.calls.filter(([name]) => name === 'register_gugu_device' || name === 'update_device').length

test('unchanged WebView configure keeps auth and status updates but only the host timer renews a healthy phone', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const fx = await fixture(async () => {})
  try {
    const handoff = t.mock.method(fx.cloud, 'configure')
    const initial = [pulses(fx), presenceWrites(fx)]
    const startedAt = fx.host.state().lastHeartbeatAt
    assert.ok(startedAt && fx.host.state().ready)
    for (let i = 0; i < 3; i++) {
      await advanceInbox(t, 15_000)
      const now = new Date().toISOString()
      const next = structuredClone(fx.config)
      next.deviceRow = { ...next.deviceRow, updated_at: now, last_seen_at: now }
      const before = fx.events.length
      await fx.host.handle({ type: 'configure', ...next })
      assert.equal(handoff.mock.callCount(), i + 1)
      assert.ok(fx.events.slice(before).some(event => event.type === 'host_state' && event.ready))
      assert.equal(fx.host.state().lastHeartbeatAt, startedAt + i * 30_000)
      assert.deepEqual([pulses(fx), presenceWrites(fx)], initial.map(n => n + i))
      await advanceInbox(t, 15_000)
      assert.deepEqual([pulses(fx), presenceWrites(fx)], initial.map(n => n + i + 1))
    }
  } finally { await fx.close() }
})

test('configure probes again when the host timer stalls, the clock moves back or connectivity recovers', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const fx = await fixture(async () => {})
  const configure = () => fx.host.handle({ type: 'configure', config: fx.config })
  try {
    const initial = pulses(fx)
    t.mock.timers.tick(29_999)
    await configure()
    assert.equal(pulses(fx), initial)
    t.mock.timers.tick(1)
    await configure()
    assert.equal(pulses(fx), initial + 1)
    t.mock.timers.setTime(Date.now() - 1000)
    await configure()
    assert.equal(pulses(fx), initial + 2)
    fx.connectivityChanged(false)
    await configure()
    assert.deepEqual(fx.devices[0].capabilities.runtimes, [])
    fx.connectivityChanged(true)
    await configure()
    assert.deepEqual(fx.devices[0].capabilities.runtimes, ['pi'])
    await configure()
    assert.equal(pulses(fx), initial + 4)
  } finally { await fx.close() }
})

test('configure publishes real changes even during a fresh heartbeat window', async () => {
  const fx = await fixture(async () => {})
  try {
    let count = pulses(fx)
    const config = structuredClone(fx.config)
    for (const change of [
      () => { config.grants.calendar = false },
      () => { config.deviceRow.capabilities.actions.actions = [{ name: 'calendar.read', available: false }] },
      () => { config.deviceRow.capabilities.app_version = '2' },
      () => { config.recordingSyncEnabled = false },
      () => { config.accessToken = 'new' },
      () => { config.refreshToken = 'rotated' },
      () => { config.expiresAt = 123456 },
    ]) {
      change()
      await fx.host.handle({ type: 'configure', config: structuredClone(config) })
      assert.equal(pulses(fx), ++count)
      await fx.host.handle({ type: 'configure', config: structuredClone(config) })
      assert.equal(pulses(fx), count)
    }
    assert.equal(fx.devices[0].capabilities.actions.actions[0].available, false)
    assert.equal(fx.devices[0].capabilities.app_version, '2')
  } finally { await fx.close() }
})

test('configure arriving during a timer heartbeat publishes only the latest permission change', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const fx = await fixture(async () => {})
  const rpc = fx.cloud.identity.rpc
  let release
  const blocked = new Promise(resolve => { release = resolve })
  fx.cloud.identity.rpc = async (name, ...args) => {
    const result = await rpc(name, ...args)
    if (name === 'runtime_instance_heartbeat') await blocked
    return result
  }
  try {
    const initial = pulses(fx)
    await advanceInbox(t, 30_000)
    assert.equal(pulses(fx), initial + 1)
    const changed = structuredClone(fx.config)
    changed.grants.calendar = false
    changed.deviceRow.capabilities.actions.actions = [{ name: 'calendar.read', available: false }]
    const pending = [fx.config, changed, structuredClone(changed)].map(config => fx.host.handle({ type: 'configure', config }))
    await flushInbox()
    assert.equal(pulses(fx), initial + 1)
    release()
    await Promise.all(pending)
    assert.equal(pulses(fx), initial + 2)
    assert.equal(fx.devices[0].capabilities.actions.actions[0].available, false)
  } finally { release(); await fx.close() }
})

test('a late configure cannot restore a revoked action locally or on the next timer heartbeat', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const started = Promise.withResolvers()
  const checked = Promise.withResolvers()
  let actions
  const fx = await fixture(async () => {}, {
    prepare: ({ cloud }) => {
      cloud.configure = async next => {
        if (next.grants.calendar) { started.resolve(); await checked.promise }
      }
    },
    actionFactory: async ({ getManifest }) => {
      actions = getManifest
      return { tools: () => [], confirmationForMessage: () => null, cancel: async () => undefined }
    },
  })
  const configure = enabled => {
    const config = structuredClone(fx.config)
    config.grants.calendar = enabled
    config.deviceRow.capabilities.actions.actions = [{ name: 'calendar.read', available: enabled }]
    return fx.host.handle({ type: 'configure', config })
  }
  try {
    const earlier = configure(true)
    await started.promise
    await configure(false)
    checked.resolve()
    await earlier
    await advanceInbox(t, 30_000)
    assert.equal(actions()[0].available, false)
    assert.equal(fx.devices[0].capabilities.actions.actions[0].available, false)
  } finally { checked.resolve(); await fx.close() }
})

test('a failed timer heartbeat does not discard a waiting configure or restore readiness before its write', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const old = Promise.withResolvers()
  const retry = Promise.withResolvers()
  const fx = await fixture(async () => {})
  const rpc = fx.cloud.identity.rpc
  let calls = 0
  fx.cloud.identity.rpc = async (name, ...args) => {
    if (name === 'runtime_instance_heartbeat') {
      if (++calls === 1) return old.promise
      await retry.promise
    }
    return rpc(name, ...args)
  }
  try {
    await advanceInbox(t, 30_000)
    assert.equal(calls, 1)
    const config = structuredClone(fx.config)
    config.deviceRow.label = 'updated'
    const pending = fx.host.handle({ type: 'configure', config }).then(() => null, error => error)
    await flushInbox()
    old.resolve({ data: null, error: { message: 'timer write failed' } })
    await flushInbox()
    try {
      assert.equal(calls, 2)
      assert.equal(fx.host.state().ready, false)
      assert.match(fx.host.state().error, /timer write failed/)
    } finally { retry.resolve() }
    assert.equal(await pending, null)
    assert.equal(fx.devices[0].label, 'updated')
    assert.equal(fx.host.state().ready, true)
  } finally { retry.resolve(); old.resolve({ data: {}, error: null }); await fx.close() }
})

for (const outcome of ['failed', 'superseded', 'signed out', 'stopped']) test(`configure during logout revalidates the latest handoff only after failure (${outcome})`, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const started = Promise.withResolvers(), checked = Promise.withResolvers(), logout = Promise.withResolvers()
  const recheck = Promise.withResolvers()
  let checks = 0, actions
  const fx = await fixture(async () => {}, {
    prepare: ({ cloud }) => {
      cloud.signOut = () => logout.promise
      cloud.configure = async () => {
        if (++checks === 2) { started.resolve(); await checked.promise }
        if (checks === 3) await recheck.promise
      }
    },
    actionFactory: async ({ getManifest }) => {
      actions = getManifest
      return { tools: () => [], confirmationForMessage: () => null, cancel: async () => undefined }
    },
  })
  const configure = enabled => {
    const config = structuredClone(fx.config)
    config.grants.calendar = enabled
    config.deviceRow.capabilities.actions.actions = [{ name: 'calendar.read', available: enabled }]
    return fx.host.handle({ type: 'configure', config })
  }
  try {
    await configure(true)
    const before = pulses(fx)
    const change = configure(false)
    await started.promise
    const pending = fx.host.handle({ type: 'auth_request', action: 'sign_out', id: randomUUID() })
    await flushInbox()
    assert.equal(fx.host.state().ready, false)
    checked.resolve()
    await change
    assert.equal(pulses(fx), before)
    if (outcome === 'superseded') await configure(true)
    if (outcome === 'stopped') await fx.host.close()
    if (outcome === 'signed out') logout.resolve({})
    else logout.reject(new Error('could not sign out'))
    await advanceInbox(t, 30_000)
    assert.equal(pulses(fx), before)
    recheck.resolve()
    await pending
    await flushInbox()
    if (outcome === 'failed' || outcome === 'superseded') {
      const expected = outcome === 'superseded'
      assert.equal(checks, 3)
      assert.equal(pulses(fx), before + 1)
      assert.equal(actions()[0].available, expected)
      assert.equal(fx.devices[0].capabilities.actions.actions[0].available, expected)
      await advanceInbox(t, 30_000)
      assert.equal(fx.devices[0].capabilities.actions.actions[0].available, expected)
    } else {
      assert.equal(checks, 2)
      assert.equal(pulses(fx), before)
      assert.equal(fx.host.state().ready, false)
    }
  } finally { recheck.resolve(); checked.resolve(); logout.resolve({}); await fx.close() }
})

test('an unchanged phone heartbeat renews presence without registering the device row again', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  try {
    const registrations = () => fx.calls.filter(([name]) => name === 'register_gugu_device').length
    const before = registrations()
    const writes = presenceWrites(fx)
    await advanceInbox(t, 30_000)
    await advanceInbox(t, 30_000)
    assert.equal(presenceWrites(fx), writes + 2)
    assert.equal(registrations(), before)
    const presence = fx.calls.filter(([name]) => name === 'update_device').slice(-2).map(([, call]) => Object.keys(call.patch).sort())
    assert.deepEqual(presence, [['last_seen_at', 'status', 'updated_at'], ['last_seen_at', 'status', 'updated_at']])
  } finally { await fx.close() }
})

test('a failed heartbeat changes admission state and other healthy signals cannot override it', async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  const original = fx.cloud.identity.rpc
  let fail = true
  fx.cloud.identity.rpc = (name, args) => name === 'register_gugu_device' && fail
    ? Promise.resolve({ data: null, error: { message: 'heartbeat unreachable' } }) : original(name, args)
  try {
    // A changed row has to be registered; an unchanged beat would renew presence alone.
    const config = { ...fx.config, deviceRow: { ...fx.config.deviceRow, label: '改名的手机' } }
    await assert.rejects(fx.host.handle({ type: 'configure', config }), /heartbeat unreachable/)
    assert.equal(fx.host.state().ready, false)
    assert.equal(fx.host.state().status, 'failed')
    fx.connectivityChanged(true)
    await fx.authChanged({ access_token: 'valid', refresh_token: 'valid', expires_at: 9999999999 })
    assert.equal(fx.host.state().ready, false)
    assert.match(fx.host.state().error, /heartbeat unreachable/)
    await assert.rejects(fx.host.invoke('sessionTimeline.sessionsList', []), /not ready/)
    fail = false
    await fx.host.handle({ type: 'configure', config })
    assert.equal(fx.host.state().ready, true)
    assert.equal(fx.host.state().error, null)
  } finally { await fx.close() }
})

test('the live phone manifest changes only after the new configuration is accepted', async () => {
  let release, configureStarted, getManifest
  const configuring = new Promise((resolve) => { configureStarted = resolve })
  const accepted = new Promise((resolve) => { release = resolve })
  const fx = await fixture(async () => assert.fail('reconfiguration does not start a turn'), {
    prepare: ({ cloud }) => {
      cloud.configure = async () => { configureStarted(); await accepted }
    },
    actionFactory: async ({ getManifest: manifest }) => {
      getManifest = manifest
      return { tools: () => [], confirmationForMessage: () => null, cancel: async () => undefined }
    },
  })
  const manifest = [{ name: 'calendar.events.list', group: 'calendar', available: true }]
  const deviceRow = { ...fx.config.deviceRow, capabilities: { actions: { v: 1, actions: manifest } } }
  const reconfigured = fx.host.handle({ type: 'configure', config: { ...fx.config, deviceRow } })
  try {
    await configuring
    assert.deepEqual(getManifest(), [])
    assert.deepEqual(fx.devices[0].capabilities.actions.actions, [])

    release()
    await reconfigured
    assert.deepEqual(getManifest(), manifest)
    assert.deepEqual(fx.devices[0].capabilities.actions.actions, manifest)
    assert.equal(fx.host.state().ready, true)
  } finally { release(); await fx.close() }
})

test('closing the task host withdraws runtimes and preserves its owner-scoped device version', async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  try {
    const device = fx.devices.find((row) => row.device_id === deviceId)
    device.capabilities.actions = { v: 1, actions: [{ name: 'calendar.events.list', available: true }] }
    device.capabilities.futureCapability = 'preserve'
    const before = structuredClone(device)
    await fx.host.close()
    assert.equal(device.status, before.status)
    assert.equal(device.last_seen_at, before.last_seen_at)
    assert.deepEqual(device.capabilities.actions, before.capabilities.actions)
    assert.equal(device.capabilities.futureCapability, 'preserve')
    assert.equal(device.capabilities.host_runtime_capability, before.capabilities.host_runtime_capability)
    assert.deepEqual(device.capabilities.runtimes, [])
    assert.deepEqual(fx.calls.find(([name, call]) => name === 'update_device' && call.patch.capabilities)[1].filters, [['device_id', deviceId], ['user_id', ownerId]])
  } finally { await fx.close() }
})

for (const capability of [3, null, undefined]) test(`closing preserves an existing runtime version value (${capability})`, async () => {
  const fx = await fixture(async () => ({ status: 'done', text: '' }))
  try {
    const device = fx.devices.find((row) => row.device_id === deviceId)
    if (capability === undefined) delete device.capabilities.host_runtime_capability
    else device.capabilities.host_runtime_capability = capability
    const before = structuredClone(device.capabilities)
    await fx.host.close()
    assert.deepEqual(device.capabilities, { ...before, runtimes: [] })
  } finally { await fx.close() }
})

for (const mode of ['cancel', 'stop', 'timeout']) test(`${mode} during a confirmed write retains its unknown outcome`, async () => {
  const cancelled = mode === 'cancel'
  let turns = 0
  let writing = false
  let writes = 0
  const fx = await fixture(async (command, hooks) => {
    if (++turns === 1) await hooks.extraTools.find((tool) => tool.name === 'phone_call').execute('confirm-write', { name: 'calendar.events.create', args: { title: 'private-old-calendar-title-7521', start: '2026-10-21T14:00:00+08:00', end: '2026-10-21T14:30:00+08:00' } })
    else {
      assert.match(hooks.systemPrompt, /durable record shows/)
      assert.match(hooks.systemPrompt, /No result provided, does not mean the action did not run/)
      assert.doesNotMatch(hooks.systemPrompt, /private-old-calendar-title-7521/)
    }
    await recordTurn(command, hooks, '请检查任务记录')
    return { status: 'done', text: '请检查任务记录' }
  }, { actionFactory: createPhoneActionRuntime, nativeCall: async (name, _args, signal) => {
    if (name === 'permissions.check' || name === 'permissions.preflight') return { ok: true }
    writes++; writing = true
    if (mode === 'timeout') return { ok: false, code: 'timeout', message: '手机原生动作在 180 秒内未返回' }
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  } })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '创建一个日程' }], randomUUID())
    await until(() => fx.host.state().sessions[0]?.status === 'needs_user', fx.events)
    const snapshot = await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    await fx.host.handle({ type: 'host_call', ownerId, source: 'native-ui', id: randomUUID(), channel: 'sessionTimeline.sessionRespond', args: [{ conversationId: created.conversationId, itemId: snapshot.settlements[0].itemId, kind: 'permission', optionId: 'approve' }] })
    await until(() => writing, fx.events)
    if (cancelled) await fx.host.handle({ type: 'cancel', ownerId, sessionId: created.conversationId })
    else if (mode === 'stop') await fx.host.close()
    await until(() => fx.events.some((event) => event.type === 'turn_failed' && event.code === 'execution_unknown'), fx.events)
    const failure = fx.events.find((event) => event.type === 'turn_failed' && event.code === 'execution_unknown')
    assert.equal(failure.status, cancelled ? 'cancelled' : 'interrupted')
    assert.match(failure.error, /result is not confirmed.*must not be repeated automatically/)
    assert.equal(turns, 1)
    assert.match(fx.host.state().sessions[0].lastError, /result is not confirmed/)
    if (mode !== 'stop') {
      await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: '先核对实际结果', clientRequestId: randomUUID() }], randomUUID())
      await until(() => turns === 2 && fx.host.state().sessions[0].lastJobStatus === 'done', fx.events)
    }
    assert.equal(writes, 1)
  } finally { await fx.close() }
})

test('a cold host preserves running jobs and executing confirmations as interrupted and warns the next real turn', async () => {
  const sessionId = randomUUID()
  const contextEpoch = randomUUID()
  const oldJobId = randomUUID()
  const pendingId = randomUUID()
  let turns = 0
  const fx = await fixture(async (command, hooks) => {
    turns++
    assert.equal(command.prompt, '先核对实际结果')
    assert.match(hooks.systemPrompt, /durable record shows.*results unconfirmed/)
    assert.doesNotMatch(hooks.systemPrompt, /private-interrupted-input|private-interrupted-args/)
    await recordTurn(command, hooks, '已提示核对')
    return { status: 'done', text: '已提示核对' }
  }, { actionFactory: createPhoneActionRuntime, prepare: async ({ root }) => {
    const directory = join(root, 'hosts', ownerId)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'host.json'), JSON.stringify({ version: 1, ownerId, agents: { [agentId]: { agentUserId: agentId, ownerId, deviceId, sessionId, contextEpoch, displayName: '手机智能体', chatId, modelId: 'free', status: 'working' } }, jobs: { [oldJobId]: { id: oldJobId, agentUserId: agentId, prompt: 'private-interrupted-input', status: 'running', createdAt: new Date(0).toISOString() } }, confirmations: { [pendingId]: { id: pendingId, ownerId, agentUserId: agentId, sessionId, contextEpoch, status: 'executing', actionName: 'calendar.events.create', question: '是否创建日程', createdAt: new Date(0).toISOString(), expiresAt: new Date(9999999999999).toISOString(), args: { title: 'private-interrupted-args' } } }, outbox: {}, requests: {}, leases: {} }))
  } })
  try {
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.equal(journal.jobs[oldJobId].status, 'interrupted')
    assert.equal(journal.confirmations[pendingId].status, 'interrupted')
    assert.equal(turns, 0)
    // Cut off while it ran: the session's time is that of the failure the bell was told of, though no turn ended.
    const [listed] = (await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions
    const [failure] = (await fx.host.invoke('sessions.attentionEvents', [null])).events
    assert.equal(Date.parse(listed.lastInteractedAt), failure.at)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: sessionId, text: '先核对实际结果', clientRequestId: randomUUID() }], randomUUID())
    await until(() => turns === 1 && fx.host.state().sessions[0].lastJobStatus === 'done', fx.events)
  } finally { await fx.close() }
})

test('native Skill settings reach Pi progressively, reject remote/busy writes and preserve task history', async () => {
  const skillId = randomUUID()
  const configured = { id: skillId, name: '核对日程', description: '使用真实手机工具', instructions: '# 主人配置\nprivate-skill-body-marker\n不能绕过系统权限。', enabled: true }
  const source = { kind: 'native-ui', ownerId }
  const commands = []
  let fx
  fx = await fixture(async (command, hooks) => {
    commands.push(command)
    const list = hooks.extraTools.find((tool) => tool.name === 'phone_skills_list')
    const read = hooks.extraTools.find((tool) => tool.name === 'phone_skills_read')
    const listing = await list.execute('discover-skills', {})
    assert.match(hooks.systemPrompt, /call phone_memory_search/)
    assert.match(hooks.systemPrompt, /use phone_memory_save only/)
    assert.doesNotMatch(hooks.systemPrompt, /private-skill-body-marker/)
    assert.doesNotMatch(JSON.stringify(listing), /private-skill-body-marker/)
    if (commands.length === 2) {
      assert.equal(listing.details.skills[0].id, skillId)
      assert.equal((await read.execute('read-skill', { id: skillId })).details.skill.instructions, configured.instructions)
      await assert.rejects(fx.host.invoke('sessionTimeline.phoneSkillsSet', [{ conversationId: command.sessionId, expectedRevision: 1, skills: [configured] }], randomUUID(), source), { code: 'session_busy' })
    } else assert.deepEqual(listing.details.skills, [])
    await recordTurn(command, hooks, '已按现有工具和授权完成')
    return { status: 'done', text: '已按现有工具和授权完成' }
  })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: '建立手机任务' }], randomUUID())
    const settings = () => fx.host.invoke('sessionTimeline.phoneSkillsGet', [{ conversationId: created.conversationId }], randomUUID(), source)
    const history = async () => (await fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])).turns
    await until(async () => commands.length === 1 && (await settings()).editable, fx.events)
    const beforeSave = await history()
    await assert.rejects(fx.host.invoke('sessionTimeline.phoneSkillsSet', [{ conversationId: created.conversationId, expectedRevision: 0, skills: [configured] }], randomUUID()), { code: 'not_granted' })
    const saveId = randomUUID()
    await fx.host.handle({ type: 'host_call', ownerId, source: 'native-ui', id: saveId, channel: 'sessionTimeline.phoneSkillsSet', args: [{ conversationId: created.conversationId, expectedRevision: 0, skills: [configured] }] })
    assert.equal(fx.events.find((event) => event.type === 'host_result' && event.id === saveId).result.revision, 1)
    assert.deepEqual(await history(), beforeSave)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: '按启用说明执行', clientRequestId: randomUUID() }], randomUUID())
    await until(async () => commands.length === 2 && (await settings()).editable, fx.events)
    assert.equal(commands[1].contextEpoch, commands[0].contextEpoch)
    const same = await fx.host.invoke('sessionTimeline.phoneSkillsSet', [{ conversationId: created.conversationId, expectedRevision: 1, skills: [configured] }], randomUUID(), source)
    assert.equal(same.revision, 1)
    const beforeDisable = await history()
    await fx.host.invoke('sessionTimeline.phoneSkillsSet', [{ conversationId: created.conversationId, expectedRevision: 1, skills: [{ ...configured, enabled: false }] }], randomUUID(), source)
    assert.deepEqual(await history(), beforeDisable)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: '不使用已禁用说明', clientRequestId: randomUUID() }], randomUUID())
    await until(async () => commands.length === 3 && (await settings()).editable, fx.events)
    assert.equal(commands[2].contextEpoch, commands[1].contextEpoch)
    assert.equal((await history()).length, 3)
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.deepEqual(Object.values(journal.jobs).map((job) => job.skillRevision), [0, 1, 2])
    assert.equal(journal.agents[agentId].skills.items[0].enabled, false)
  } finally { await fx.close() }
})

test('parent EOF during a requested host stop waits for the same persistence and cloud cleanup', async () => {
  let releaseCleanup
  const cleanup = new Promise((resolve) => { releaseCleanup = resolve })
  let cleanupStarted = false, cloudCloses = 0, parentClosed = false
  const fx = await fixture(async () => ({ status: 'done', text: '' }), { prepare: async ({ cloud }) => {
    cloud.close = async () => { cloudCloses++; cleanupStarted = true; await cleanup }
  } })
  const input = new EventEmitter(), output = new EventEmitter()
  const entry = createAgentEntry({ runTurn: async () => assert.fail('no new turn during shutdown'), cancelTurn: () => {},
    startPhoneAgentHost: async () => fx.host, bridge: { close: () => {} }, output: () => {} })
  const bound = bindAgentEntry(entry, { input, output, onError: (error) => assert.fail(error.message),
    onTimeout: () => assert.fail('cleanup should complete before the shutdown deadline'), onClosed: () => { parentClosed = true } })
  try {
    input.emit('line', JSON.stringify({ type: 'host_start', ownerId }))
    await new Promise((resolve) => setImmediate(resolve))
    input.emit('line', JSON.stringify({ type: 'host_stop', ownerId }))
    await until(() => cleanupStarted, fx.events)
    input.emit('close')
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(parentClosed, false, 'parent must not exit while the original cleanup is pending')
    assert.equal(cloudCloses, 1)
    releaseCleanup()
    await bound.close()
    assert.equal(parentClosed, true)
    assert.equal(cloudCloses, 1)
  } finally {
    releaseCleanup()
    await bound.close()
    await fx.close()
  }
})

test('session get exposes native running and terminal proof for the exact latest admitted prompt',async()=>{
 let finish
 const gate=new Promise(resolve=>{finish=resolve})
 const fx=await fixture(async()=>{await gate;return {status:'done',text:''}})
 const caller={sessionId:randomUUID(),deviceId:'coordinator'}
 const messageId=randomUUID()
 try{
  const created=await fx.host.invoke('sessionTimeline.sessionCreate',[{harness:'pi',prompt:'Initial task',clientRequestId:randomUUID()}],'create-proof')
  await until(()=>Boolean(fx.host.state().execution),fx.events)
  const get=()=>fx.host.invoke('agentSession.get',[caller,{action:'get',session_id:created.conversationId}],'proof')
  const running=await get()
  assert.equal(running.preview.running,true)
  assert.equal(running.preview.ended,null)
  finish()
  await until(()=>fx.host.state().sessions.some(row=>row.sessionId===created.conversationId&&row.lastJobStatus==='done'),fx.events)
  await fx.host.invoke('agentSession.message',[caller,{action:'message',session_ids:[created.conversationId],text:'Next original prompt',client_message_id:messageId,client_message_at:'2026-10-26T08:00:00Z'}],'next-proof')
  await until(()=>fx.host.state().sessions.some(row=>row.sessionId===created.conversationId&&row.lastJobStatus==='done'),fx.events)
  const ended=await get()
  assert.equal(ended.preview.running,false)
  assert.equal(ended.preview.ended.kind,'done')
  assert.equal(ended.preview.entries.at(-1).messageId,messageId)
 }finally{finish();await fx.close()}
})

for (const channel of ['sessions.archiveRetainingIdentity', 'sessions.archiveSession']) {
  test(channel + ' keeps phone membership and restores the same local session', async () => {
    const fx = await fixture(async () => ({ status: 'done', text: 'ok' }))
    try {
      const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'keep' }], 'phone-archive')
      await until(() => fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
      const args = [created.projectId, created.conversationId]
      const result = await fx.host.invoke(channel, [...args, { removeSocialIdentity: true }])
      assert.equal(result.archived[0].sessionId, created.conversationId)
      assert.equal((await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions.length, 0)
      assert.deepEqual(fx.calls.filter(([name]) => name === 'archive_user'), [])
      const restored = await fx.host.invoke('sessions.restoreSession', args)
      assert.equal(restored.id, created.conversationId)
      assert.equal(restored.agentUserId, agentId)
      assert.equal((await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions[0].agent.userId, agentId)
    } finally { await fx.close() }
  })
}

test('retire keeps phone history but the shared view excludes it from inbox and live inventory', async () => {
  let nudge
  const fx = await fixture(async (command, hooks) => {
    await recordTurn(command, hooks, 'kept history')
    return { status: 'done', text: 'kept history' }
  }, { onRpcStart: ({ onCommand }) => { nudge = onCommand } })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'keep history' }], 'archive-contract')
    await until(() => fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events)
    fx.commands.push({ id: randomUUID(), type: 'agent.retire', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } })
    await nudge()
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.equal(journal.agents[agentId].status, 'archived')
    await assert.rejects(fx.host.invoke('sessions.restoreSession', [created.projectId, created.conversationId]), /Not an owner-archived/)
    assert.equal(journal.agents[agentId].sessionId, created.conversationId)
    assert.equal(Object.values(journal.jobs)[0].text, 'kept history')
    assert.equal((await fx.host.invoke('sessionTimeline.sessionsList', [])).sessions.length, 0)
    const pulls = fx.calls.filter(([name]) => name === 'pull_agent_inbox_v2').length
    fx.commands.push({ id: randomUUID(), type: 'agent.deliver', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId } })
    await nudge()
    assert.equal(fx.calls.filter(([name]) => name === 'pull_agent_inbox_v2').length, pulls)
    assert.deepEqual(fx.calls.filter(([name]) => name === 'archive_user'), [])
  } finally { await fx.close() }
})

test('the conversation queue reserves edits across entry points and resumes the same native input after saving', async () => {
  let releaseFirst
  const firstGate = new Promise(resolve => { releaseFirst = resolve })
  const prompts = []
  const fx = await fixture(async (command, hooks) => {
    prompts.push(command.prompt)
    if (prompts.length === 1) await firstGate
    await recordTurn(command, hooks, 'completed')
    return { status: 'done', text: 'completed' }
  })
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'first input' }], randomUUID())
    await until(() => prompts.length === 1, fx.events)
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'queued input', clientRequestId: randomUUID() }], randomUUID())
    const snapshot = () => fx.host.invoke('sessionTimeline.sessionSnapshot', [{ conversationId: created.conversationId }])
    const queued = (await snapshot()).queuedPrompts[0]
    const mutate = action => fx.host.invoke('sessionTimeline.sessionQueue', [{ conversationId: created.conversationId, action }], randomUUID())
    await mutate({ kind: 'edit', id: queued.id, text: queued.text, queueEdit: { draftText: 'editing from another entry', originalDraftText: 'normal draft' } })
    assert.equal((await snapshot()).queuedPrompts[0].queueEdit.draftText, 'editing from another entry')
    releaseFirst()
    await until(() => fx.host.state().execution === null, fx.events)
    assert.deepEqual(prompts, ['first input'])
    await mutate({ kind: 'edit', id: queued.id, text: 'edited native input', queueEdit: null })
    await until(() => prompts.length === 2 && fx.host.state().execution === null, fx.events)
    assert.deepEqual(prompts, ['first input', 'edited native input'])
    assert.deepEqual((await snapshot()).queuedPrompts, [])
  } finally { releaseFirst(); await fx.close() }
})

test('a file sent with a turn is a link line in its words; a legacy client\'s file lines still follow the words', async () => {
  const prompts = [];
  const itemId = randomUUID();
  const linked = `original caption\n\n[brief.txt](gugu-file://${itemId})`;
  const legacyLines = `[附件] brief.txt (text/plain)\n[Not on this computer. To read or change it: download_file {file: "gugu-file://${itemId}"}]`;
  const fx = await fixture(async (command, hooks) => {
    prompts.push(command.prompt);
    await recordTurn(command, hooks, 'read it');
    return { status: 'done', text: 'read it' };
  });
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'initial plain input' }], randomUUID());
    await until(() => prompts.length === 1 && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events);
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: linked, clientRequestId: randomUUID() }], randomUUID());
    await until(() => prompts.length === 2 && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events);
    assert.equal(prompts[1], linked);
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'old caption', files: [{ itemId, name: 'brief.txt', promptText: legacyLines }], clientRequestId: randomUUID() }], randomUUID());
    await until(() => prompts.length === 3 && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events);
    assert.equal(prompts[2], `old caption\n\n${legacyLines}`);
    const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'));
    assert.equal(Object.values(journal.agents)[0].fileInputs, undefined);
  } finally { await fx.close(); }
});

test('sends comments ahead of the words and restores them beside the words, as a desktop host does', async () => {
  const prompts = [];
  const annotations = [{ number: 1, target: 'docs/index.html', comment: 'Make it red', promptText: '# All comments\n\n## User Comment 1\nHTML preview\nComment:\nMake it red' }];
  const fx = await fixture(async (command, hooks) => {
    prompts.push(command.prompt);
    await recordTurn(command, hooks, 'done');
    return { status: 'done', text: 'done' };
  });
  try {
    const created = await fx.host.invoke('sessionTimeline.sessionCreate', [{ harness: 'pi', prompt: 'initial plain input' }], randomUUID());
    await until(() => prompts.length === 1 && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events);
    await fx.host.invoke('sessionTimeline.sessionSend', [{ conversationId: created.conversationId, text: 'apply each comment', annotations, clientRequestId: randomUUID() }], randomUUID());
    await until(() => prompts.length === 2 && fx.host.state().sessions[0]?.lastJobStatus === 'done', fx.events);
    assert.equal(prompts[1], `${annotations[0].promptText}\n\napply each comment`);
    await fx.host.close();
    const reopened = await openPhoneAgentStore(fx.root, ownerId), agent = Object.values(reopened.state.agents)[0];
    reopened.state.jobs = {}; await reopened.save();
    const timeline = createPhoneTimelineRuntime({ root: fx.root, store: reopened, authorize: async () => {} });
    try {
      const snapshot = await timeline.snapshot(agent, {});
      const item = snapshot.turns.flatMap(turn => turn.items).find(item => item.kind === 'message' && item.role === 'user' && item.annotations?.length);
      assert.equal(item.text, 'apply each comment');
      assert.deepEqual(item.annotations, annotations);
    } finally { await timeline.close(); }
  } finally { await fx.close(); }
});

test('a delivery from an App is recorded as failed with its reason, and reads no inbox', async () => {
  let nudge
  const fx = await fixture(async () => { throw new Error('no model turn expected') }, { prepare: seedInboxAgents, onRpcStart: ({ onCommand }) => { nudge = onCommand } })
  try {
    await until(() => inboxCalls(fx).length > 0)
    const before = inboxCalls(fx).length
    fx.commands.push({ id: randomUUID(), type: 'agent.deliver', status: 'pending', created_at: new Date().toISOString(), payload: { agent_user_id: agentId, source: 'notes' } })
    await nudge()
    await flushInbox()
    const command = fx.commands.at(-1)
    assert.equal(command.status, 'error')
    assert.deepEqual(command.result, { reason: 'appUnavailable' })
    assert.equal(inboxCalls(fx).length, before)
  } finally { await fx.close() }
})

test('a send to an archived recipient beside an active one is refused whole before any is admitted, in either order', async () => {
  const archivedId = '55555555-5555-4555-8555-555555555555'
  const activeSession = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const archivedSession = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const caller = { deviceId: 'fixture', sessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }
  for (const order of [[archivedSession, activeSession], [activeSession, archivedSession]]) {
    const fx = await fixture(async () => ({ status: 'done', text: '' }), {
      prepare: async ({ root }) => {
        const store = await openPhoneAgentStore(root, ownerId)
        for (const [id, sessionId, status] of [[agentId, activeSession, 'idle'], [archivedId, archivedSession, 'archived']]) {
          store.state.agents[id] = { agentUserId: id, ownerId, deviceId, sessionId, status, chatId, modelId: 'free', displayName: 'Fixture', contextEpoch: randomUUID(), createdAt: new Date().toISOString() }
        }
        await store.save()
      }
    })
    try {
      await assert.rejects(fx.host.invoke('agentSession.message', [caller, { action: 'message', session_ids: order, text: 'hello' }], randomUUID()),
        { code: 'SESSION_NOT_FOUND', admission: 'rejected' })
      const journal = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
      assert.deepEqual(Object.values(journal.jobs), [], `order ${order.join(', ')}`)
    } finally { await fx.close() }
  }
})

test('startup checks the retained phone agent before draining a pending personal message', async () => {
  let id
  const fx = await fixture(async () => assert.fail('must not run a model'), { prepare: async context => {
    await seedInboxAgents(context, [agentId])
    const store = await openPhoneAgentStore(context.root, ownerId)
    const job = await admitPhoneJob(store, { id: randomUUID(), agentUserId: agentId, prompt: 'saved',
      route: { kind: 'task', senderUserId: ownerId, personalAdmission: 'owner-input' } }, { agent: store.state.agents[agentId], deviceId })
    job.status = 'done'
    id = job.personalMessages.input.publicationId
    await store.save()
    context.users.splice(0, 1)
  } })
  try {
    assert.match(fx.host.state().sessions[0].lastError, /历史已保留/)
    const saved = JSON.parse(await readFile(join(fx.root, 'hosts', ownerId, 'host.json'), 'utf8'))
    assert.equal(fx.calls.filter(([name]) => name === 'publish_native_conversation_message').length, 0)
    assert.equal(saved.conversationOutbox[id].status, 'pending')
  } finally { await fx.close() }
})
