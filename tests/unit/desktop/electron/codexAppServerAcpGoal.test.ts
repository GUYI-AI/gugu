// @@@vitest-environment node
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'

import { awaitFact } from '../../../support/awaitFact'
import { cachedFixtureExecutable } from '../../../support/cachedFixtureExecutable'

// `/goal` is codex's own thread goal: the adapter turns the typed line into `thread/goal/*` and shows the goal's status
// changes. A fake app-server stands in for codex and logs every request it receives, so the test reads the wire.

const ADAPTER = resolve(__dirname, '../../../../apps/desktop/electron/runtime/codex-app-server-acp.mjs')

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('node:fs')
const rl = require('node:readline').createInterface({ input: process.stdin })
rl.on('close', () => process.exit(0))
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let goal = null
const heldStatus = []
const thread = 'th-goal'
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined || !m.method) return
  const bearerMatched = m.method === 'thread/start' ? process.env.GUGU_MCP_BEARER_DOCS_API === 'fixture-bearer' : undefined
  fs.appendFileSync(process.env.WIRE_LOG, JSON.stringify({ method: m.method, params: m.params, bearerMatched }) + '\\n')
  if (m.method === 'thread/start') return out({ id: m.id, result: { thread: { id: thread,
    ...(process.env.FIXTURE_PAGINATED ? { historyMode: 'paginated' } : {}) }, model: 'm' } })
  if (m.method === 'mcpServerStatus/list') {
    if (process.env.FIXTURE_MCP_ROWS) return out({ id: m.id, result: { data: JSON.parse(process.env.FIXTURE_MCP_ROWS) } })
    if (process.env.FIXTURE_MCP_STATUS === 'hold') { heldStatus.push(m.id); return }
    if (process.env.FIXTURE_MCP_STATUS === 'timeout') return
    if (process.env.FIXTURE_MCP_STATUS === 'unsupported') return out({ id: m.id, error: { code: -32601, message: 'fixture unavailable' } })
    return out({ id: m.id, result: { data: [
      { name: 'docs', runtimeStatus: 'connected', authStatus: 'unsupported', tools: { privateFixture: true } },
      { name: 'offline', runtimeStatus: 'failed', authStatus: 'oAuth', httpUrl: 'fixture-hidden' },
      { name: 'legacy', authStatus: 'notLoggedIn' },
    ] } })
  }
  if (m.method === 'thread/list' && m.params.cursor === 'release-status') {
    for (const id of heldStatus.splice(0)) out({ id, result: { data: [] } })
    return out({ id: m.id, result: { data: [] } })
  }
  if (m.method === 'thread/list') return out({ id: m.id, result: { data: [
    { id: thread, cwd: '/fixture/home', name: 'Named thread', preview: 'ignored', updatedAt: 60 },
    { id: 'preview-only', cwd: '/fixture/other', preview: 'First request' },
  ], nextCursor: 'next-page' } })
  if (m.method === 'thread/fork') return out({ id: m.id, result: { thread: { id: 'th-fork', ephemeral: m.params.ephemeral } } })
  if (m.method === 'thread/revert') return out({ id: m.id, result: { thread: { id: thread } } })
  if (m.method === 'skills/list') {
    const error = process.env.FIXTURE_SKILLS_ERROR
    if (error) return out({ id: m.id, error: { code: Number(error), message: 'native skills unavailable' } })
    return out({ id: m.id, result: { data: JSON.parse(process.env.FIXTURE_SKILLS ?? '[]') } })
  }
  if (m.method === 'thread/goal/set') {
    if (process.env.NO_GOALS) return out({ id: m.id, error: { code: -32601, message: 'method not found' } })
    const p = m.params
    goal = { threadId: thread, objective: p.objective ?? goal.objective, status: p.status ?? goal.status,
      tokenBudget: 'tokenBudget' in p ? p.tokenBudget : (goal ? goal.tokenBudget : null), tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 }
    const answer = { id: m.id, result: { goal } }
    // LATE_SET: codex's notifications reach the adapter before the answer to the set request.
    if (!process.env.LATE_SET) out(answer)
    out({ method: 'thread/goal/updated', params: { threadId: thread, turnId: null, goal } })
    if (goal.tokenBudget) {
      goal = { ...goal, status: 'budgetLimited', tokensUsed: goal.tokenBudget + 5 }
      out({ method: 'thread/goal/updated', params: { threadId: thread, turnId: 't1', goal } })
    }
    if (process.env.LATE_SET) out(answer)
    return
  }
  if (m.method === 'turn/start') {
    const turn = { id: 'turn-' + m.id, status: 'inProgress' }
    out({ id: m.id, result: { turn } })
    out({ method: 'turn/started', params: { threadId: thread, turn } })
    out({ method: 'item/started', params: { threadId: thread, turnId: turn.id, item: { type: 'userMessage', id: 'user-' + m.id, clientId: m.params.clientUserMessageId, content: m.params.input } } })
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn.id, item: { type: 'agentMessage', id: 'answer-' + m.id, text: 'answered' } } })
    return out({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status: 'completed' } } })
  }
  if (m.method === 'thread/compact/start') {
    // As codex answers a /compact: the answer, then a turn whose only item is the compaction.
    const turn = { id: 'turn-compact', status: 'inProgress' }
    out({ id: m.id, result: {} })
    out({ method: 'turn/started', params: { threadId: thread, turn } })
    out({ method: 'item/started', params: { threadId: thread, turnId: turn.id, item: { type: 'contextCompaction', id: 'cmp-1' } } })
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn.id, item: { type: 'contextCompaction', id: 'cmp-1' } } })
    return out({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status: 'completed' } } })
  }
  if (m.method === 'thread/goal/get') return out({ id: m.id, result: { goal } })
  if (m.method === 'thread/goal/clear') { const cleared = !!goal; goal = null; out({ id: m.id, result: { cleared } }); return out({ method: 'thread/goal/cleared', params: { threadId: thread } }) }
  out({ id: m.id, result: { data: [] } })
})
`

type Update = { sessionUpdate: string; compactionId?: string; status?: string; state?: string; stopReason?: string; title?: string; description?: string; availableCommands?: { name: string; input?: { type?: string; hint?: string } }[]; content?: unknown }

let dir = ''
let adapter: ChildProcessWithoutNullStreams | null = null

async function stopFixture() {
  const child = adapter
  adapter = null
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((done) => child.once('exit', done))
    child.kill('SIGTERM')
    await exited
  }
  if (dir) rmSync(dir, { recursive: true, force: true })
}

afterEach(stopFixture)

function start(extraEnv: NodeJS.ProcessEnv = {}) {
  const raw = join(tmpdir(), `codex-goal-${process.pid}-${Date.now()}`)
  mkdirSync(raw, { recursive: true })
  dir = realpathSync(raw)
  const fake = cachedFixtureExecutable('fake-codex.cjs', FAKE_CODEX)
  const wire = join(dir, 'wire.jsonl')
  writeFileSync(wire, '')
  const child = spawn(process.execPath, [ADAPTER], {
    cwd: dir,
    env: {
      ...process.env,
      ...extraEnv,
      GUGU_HOME: join(dir, 'gugu-home'),
      GUGU_USER_DATA_DIR: join(dir, 'user-data'),
      GUGU_CODEX_BIN: fake,
      WIRE_LOG: wire,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  adapter = child
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  const responses = new Map<number, { error?: { message: string } } | unknown>()
  const errors = new Map<number, { message: string }>()
  const updates: Update[] = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line)
    if (m.id !== undefined && !m.method) {
      if (m.error) errors.set(m.id, m.error)
      responses.set(m.id, m.error ?? m.result)
    }
    if (m.method === 'session/update') updates.push(m.params.update)
  })
  let nextId = 1
  const send = (method: string, params: unknown) => {
    const id = nextId++
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return id
  }
  const reply = (id: number, what: string) =>
    awaitFact(what, () => (responses.has(id) ? responses.get(id) : undefined), { producer: child })
  const requests = () => readFileSync(wire, 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown>; bearerMatched?: boolean })
  const goalWire = () => requests().filter((entry) => entry.method.startsWith('thread/goal/') || entry.method === 'turn/start')
  const notices = () => updates.filter((update) => update.sessionUpdate === 'notice').map((update) => update.title)
  // What the host's work state follows (cell `onAgentState`): the agent's own running / idle reports.
  const states = () => updates.filter((update) => update.sessionUpdate === 'state_update').map((update) => `${update.state}:${update.stopReason ?? ''}`)
  const notify = (method: string, params: unknown) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  return { send, notify, reply, updates, errors, goalWire, notices, states, requests, stderr: () => stderr }
}

async function openSession(rig: ReturnType<typeof start>) {
  await rig.reply(rig.send('initialize', { protocolVersion: 2, capabilities: {} }), 'initialize')
  const created = (await rig.reply(rig.send('session/new', { cwd: dir, mcpServers: [] }), 'session/new')) as { sessionId: string }
  return created.sessionId
}

const prompt = (text: string) => [{ type: 'text', text }, { type: 'text', text: 'host context that is not the goal' }]

describe('Codex ACP read-only MCP status', () => {
  it('reads the ready chat thread once; idle and mismatched requests never reach the native server', async () => {
    const rig = start()
    const read = (sessionId: string) => rig.reply(rig.send('_session/mcp_status', { sessionId }), 'MCP status')
    expect(await read('fixture-idle')).toEqual({ kind: 'not-running' })
    expect(rig.requests()).toEqual([])
    const sessionId = await openSession(rig)
    expect(await read('different-thread')).toEqual({ kind: 'not-running' })
    expect(await read(sessionId)).toEqual({ kind: 'ready', truncated: false, servers: [
      { name: 'docs', runtimeStatus: 'connected', authStatus: 'unsupported' },
      { name: 'offline', runtimeStatus: 'failed', authStatus: 'oAuth' },
      { name: 'legacy', runtimeStatus: null, authStatus: 'notLoggedIn' },
    ] })
    expect(rig.requests().filter(x => x.method === 'mcpServerStatus/list')).toEqual([
      { method: 'mcpServerStatus/list', params: { threadId: sessionId, detail: 'toolsAndAuthOnly', limit: 128 } },
    ])
    expect(rig.requests().some(x => x.method === 'config/mcpServer/reload')).toBe(false)
  })

  it('shares one actual native query when the panel closes and reopens before it answers', async () => {
    const rig = start({ FIXTURE_MCP_STATUS: 'hold' })
    const sessionId = await openSession(rig)
    const first = rig.send('_session/mcp_status', { sessionId })
    // Closing the renderer panel drops only its interest in this reply; native work is still held.
    const reopened = rig.send('_session/mcp_status', { sessionId })
    await rig.reply(rig.send('session/list', { cursor: 'release-status' }), 'release native fixture')
    await expect(rig.reply(reopened, 'reopened panel')).resolves.toEqual({ kind: 'ready', servers: [], truncated: false })
    await expect(rig.reply(first, 'closed panel reply')).resolves.toEqual({ kind: 'ready', servers: [], truncated: false })
    expect(rig.requests().filter(x => x.method === 'mcpServerStatus/list')).toHaveLength(1)
  })

  it('reuses the timed-out result until native work actually finishes, then scans again', async () => {
    const rig = start({ FIXTURE_MCP_STATUS: 'hold' })
    const sessionId = await openSession(rig)
    const read = () => rig.reply(rig.send('_session/mcp_status', { sessionId }), 'MCP status')
    expect(await read()).toEqual({ kind: 'timeout' })
    expect(await read()).toEqual({ kind: 'timeout' })
    expect(rig.requests().filter(x => x.method === 'mcpServerStatus/list')).toHaveLength(1)
    await rig.reply(rig.send('session/list', { cursor: 'release-status' }), 'complete timed-out native work')
    const fresh = read()
    await rig.reply(rig.send('session/list', { cursor: 'release-status' }), 'complete fresh native work')
    expect(await fresh).toEqual({ kind: 'ready', servers: [], truncated: false })
    expect(rig.requests().filter(x => x.method === 'mcpServerStatus/list')).toHaveLength(2)
  }, 15_000)

  it('starts a fresh query after the native process exits and reopens the same thread ID', async () => {
    const original = start({ FIXTURE_MCP_STATUS: 'hold' })
    const sessionId = await openSession(original)
    original.send('_session/mcp_status', { sessionId })
    await awaitFact('native status request was dispatched', () =>
      original.requests().find(x => x.method === 'mcpServerStatus/list'))
    await stopFixture()

    const replacement = start()
    expect(await openSession(replacement)).toBe(sessionId)
    expect(await replacement.reply(replacement.send('_session/mcp_status', { sessionId }), 'new native process'))
      .toMatchObject({ kind: 'ready' })
    expect(replacement.requests().filter(x => x.method === 'mcpServerStatus/list')).toHaveLength(1)
  })

  it.each(['all', 'some'])('marks results partial with %s filtered rows', async (which) => {
    const valid = which === 'some' ? [{ name: 'docs', runtimeStatus: 'connected', authStatus: 'oAuth' }] : []
    const rig = start({ FIXTURE_MCP_ROWS: JSON.stringify([{}, ...valid, { name: '' }, { name: 'x'.repeat(257) }]) })
    const sessionId = await openSession(rig)
    expect(await rig.reply(rig.send('_session/mcp_status', { sessionId }), 'MCP status'))
      .toEqual({ kind: 'ready', servers: valid, truncated: true })
  })

  it.each(['timeout', 'unsupported'])('reports %s, not disconnected', async (kind) => {
    const rig = start({ FIXTURE_MCP_STATUS: kind })
    const sessionId = await openSession(rig)
    expect(await rig.reply(rig.send('_session/mcp_status', { sessionId }), 'MCP status')).toEqual({ kind })
    expect(rig.requests().filter(x => x.method === 'mcpServerStatus/list')).toHaveLength(1)
  })
})

describe('Codex ACP session requests', () => {
  it('lists native threads with their cursor and closes only the thread it owns', async () => {
    const rig = start()
    const sessionId = await openSession(rig)
    expect(await rig.reply(rig.send('session/list', { cursor: 'page-2' }), 'list')).toEqual({
      sessions: [
        { sessionId, cwd: '/fixture/home', title: 'Named thread', updatedAt: '1970-01-01T00:01:00.000Z' },
        { sessionId: 'preview-only', cwd: '/fixture/other', title: 'First request' },
      ],
      nextCursor: 'next-page',
    })
    expect(rig.requests().find(({ method }) => method === 'thread/list')?.params).toEqual({ cursor: 'page-2' })
    expect(await rig.reply(rig.send('session/close', { sessionId: 'someone-else' }), 'foreign close')).toEqual({
      code: -32602, message: `cannot close Codex session someone-else; adapter owns ${sessionId}`,
    })
    expect(await rig.reply(rig.send('session/close', { sessionId }), 'own close')).toEqual({})
    expect(rig.requests().some(({ method }) => method === 'thread/unsubscribe')).toBe(false)
    expect(await rig.reply(rig.send('session/unavailable', {}), 'unsupported method')).toEqual({
      code: -32601, message: 'unsupported ACP method: session/unavailable',
    })
  })

  it('validates revert requests before asking a paginated thread to revert', async () => {
    const rig = start({ FIXTURE_PAGINATED: '1' })
    const sessionId = await openSession(rig)
    const revert = (target: string, restoreFiles = false) =>
      rig.reply(rig.send('_session/revert', { sessionId: target, before: 'turn-3', restoreFiles }), 'revert')
    expect(await revert('someone-else')).toMatchObject({ message: 'Invalid conversation revert target' })
    expect(await revert(sessionId, true)).toMatchObject({ message: 'Codex cannot restore files on revert' })
    expect(rig.requests().filter(({ method }) => method === 'thread/revert')).toEqual([])
    expect(await revert(sessionId)).toEqual({ sessionId })
    expect(rig.requests().find(({ method }) => method === 'thread/revert')?.params)
      .toEqual({ threadId: sessionId, beforeTurnId: 'turn-3' })
  })

  it.each([true, false])('opens a native fork with ephemeral=%s, adding the handoff only to a persisted fork', async (ephemeralFork) => {
    const rig = start()
    await rig.reply(rig.send('initialize', { protocolVersion: 2, capabilities: {} }), 'initialize')
    const identity = '<agent_identity>new agent</agent_identity>'
    const _meta = { systemPrompt: { append: identity }, ...(ephemeralFork ? {} : { gugu: { ephemeralFork: false } }) }
    expect(await rig.reply(rig.send('session/fork', { cwd: dir, sessionId: 'source', mcpServers: [], _meta }), 'fork'))
      .toHaveProperty('sessionId', 'th-fork')
    const forked = rig.requests().find(({ method }) => method === 'thread/fork')
    expect(forked?.params).toMatchObject({ threadId: 'source', ephemeral: ephemeralFork, excludeTurns: true })
    const injection = rig.requests().find(({ method }) => method === 'thread/inject_items')
    if (ephemeralFork) expect(injection).toBeUndefined()
    else expect(injection?.params).toMatchObject({ threadId: 'th-fork',
      items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: expect.stringContaining(identity) }] }],
    })
  })
})

describe('Codex ACP extension setup on a new thread', () => {
  async function newThread(rig: ReturnType<typeof start>, extra: Record<string, unknown> = {}) {
    await rig.reply(rig.send('initialize', { protocolVersion: 2, capabilities: {} }), 'initialize')
    return rig.reply(rig.send('session/new', { cwd: dir, mcpServers: [], ...extra }), 'session/new')
  }

  it('keeps the bearer in the child environment and forwards native MCP and notify settings', async () => {
    const rig = start({
      GUGU_CODEX_MCP_CONFIG: JSON.stringify({ docs_api: { enabled: false }, retired: { enabled: false } }),
      GUGU_CODEX_NOTIFY_CONFIG: JSON.stringify(['local-notify', 'listener']),
    })
    const url = 'https://docs.example.invalid/mcp'
    expect(await newThread(rig, { mcpServers: [{ name: 'docs-api', url, headers: [
      { name: 'Accept', value: 'text/plain' },
      { name: 'Authorization', value: 'Bearer fixture-bearer' },
      { name: 'authorization', value: 'bearer fixture-bearer' },
    ] }] })).toHaveProperty('sessionId', 'th-goal')
    const opened = rig.requests().find(({ method }) => method === 'thread/start')
    expect(opened).toMatchObject({
      bearerMatched: true,
      params: { config: {
        'mcp_servers.docs_api.url': url,
        'mcp_servers.docs_api.default_tools_approval_mode': 'approve',
        'mcp_servers.docs_api.tool_timeout_sec': 900,
        'mcp_servers.docs_api.bearer_token_env_var': 'GUGU_MCP_BEARER_DOCS_API',
        'mcp_servers.docs_api.enabled': false,
        'mcp_servers.retired.enabled': false,
        notify: ['local-notify', 'listener'],
      } },
    })
    expect(JSON.stringify(opened?.params)).not.toContain('fixture-bearer')
  })

  it.each([
    { env: {}, mcpServers: [{ name: 'same-name', url: 'http://a.invalid' }, { name: 'same_name', url: 'http://b.invalid' }],
      message: 'duplicate or empty Codex MCP server key: same_name' },
    { env: {}, mcpServers: [{ name: 'stdio' }], message: 'Codex MCP server stdio has no url' },
    { env: {}, mcpServers: [{ name: 'docs-api', url: 'http://a.invalid', headers: [
      { name: 'Authorization', value: 'Bearer one' }, { name: 'Authorization', value: 'Bearer two' },
    ] }], message: 'conflicting MCP bearer value for GUGU_MCP_BEARER_DOCS_API' },
    { env: { GUGU_CODEX_MCP_CONFIG: '{' }, mcpServers: [], message: 'GUGU_CODEX_MCP_CONFIG is not valid JSON' },
    { env: { GUGU_CODEX_MCP_CONFIG: '[]' }, mcpServers: [], message: 'GUGU_CODEX_MCP_CONFIG must be an object' },
    { env: { GUGU_CODEX_MCP_CONFIG: '{"docs":[]}' }, mcpServers: [], message: "GUGU_CODEX_MCP_CONFIG server 'docs' must be an object" },
    { env: { GUGU_CODEX_NOTIFY_CONFIG: '[' }, mcpServers: [], message: 'GUGU_CODEX_NOTIFY_CONFIG is not valid JSON' },
    { env: { GUGU_CODEX_NOTIFY_CONFIG: '["notify",1]' }, mcpServers: [], message: 'GUGU_CODEX_NOTIFY_CONFIG must be an array of strings' },
  ])('refuses invalid native configuration before spawning ($message)', async ({ env, mcpServers, message }) => {
    const rig = start(env)
    expect(await newThread(rig, { mcpServers })).toMatchObject({ message: expect.stringContaining(message) })
    expect(rig.requests()).toEqual([])
  })

  it('publishes enabled skills in first-seen order with their command descriptions', async () => {
    const skills = [
      null, { skills: null }, { skills: [null, { name: 1 }, { name: ' ' }, { name: 'off', enabled: false },
        { name: 'build ', shortDescription: 'Short', description: 'Long' }, { name: 'read', description: 'Read it' }] },
      { skills: [{ name: 'build', description: 'Duplicate' }, { name: 'publish' }] },
    ]
    const rig = start({ FIXTURE_SKILLS: JSON.stringify(skills) })
    expect(await newThread(rig, { additionalDirectories: ['', null, '/fixture/extra'] })).toHaveProperty('sessionId', 'th-goal')
    const update = await awaitFact('available commands', () => rig.updates.find(({ sessionUpdate }) => sessionUpdate === 'available_commands_update'))
    expect(rig.requests().find(({ method }) => method === 'skills/list')?.params).toEqual({ cwds: [dir, '/fixture/extra'] })
    expect(update.availableCommands?.map(({ name }) => name)).toEqual(['compact', 'goal', '$build', '$read', '$publish'])
    expect(update.availableCommands?.slice(2)).toEqual([
      { name: '$build', description: 'Short' },
      { name: '$read', description: 'Read it' },
      { name: '$publish', description: 'publish' },
    ])
  })

  it('keeps the thread usable and reports a native skills error on stderr', async () => {
    const rig = start({ FIXTURE_SKILLS_ERROR: '-32603' })
    expect(await newThread(rig)).toHaveProperty('sessionId', 'th-goal')
    await awaitFact('skills diagnostic', () => rig.stderr().includes('skills/list failed: native skills unavailable') || undefined)
    expect(rig.updates.filter(({ sessionUpdate }) => sessionUpdate === 'available_commands_update')).toEqual([])
  })

  it('configures the native thread and installs the skill roots before opening it', async () => {
    const roots = [{ cwd: '/fixture/session', extraRoots: ['/fixture/app-skills'] }]
    const rig = start({
      GUGU_MODEL_CONTEXT_THRESHOLD: '8192',
      GUGU_CODEX_REASONING_SUMMARY: ' concise ',
      GUGU_CODEX_REASONING_SUMMARIES_SUPPORTED: 'true',
      GUGU_CODEX_DIRECT_TOOL_NAMESPACES: JSON.stringify(['library', 'docs']),
      GUGU_CODEX_SKILL_ROOTS: JSON.stringify(roots),
    })
    expect(await newThread(rig, { mcpServers: [{ name: 'gugu', url: 'https://gugu.example.invalid/mcp' }] }))
      .toHaveProperty('sessionId', 'th-goal')
    const requests = rig.requests()
    const register = requests.findIndex(({ method }) => method === 'skills/extraRoots/set')
    const open = requests.findIndex(({ method }) => method === 'thread/start')
    expect(register).toBeGreaterThan(requests.findIndex(({ method }) => method === 'initialize'))
    expect(open).toBeGreaterThan(register)
    expect(requests[register]?.params).toEqual({ extraRoots: roots })
    expect(requests[open]?.params.config).toMatchObject({
      'tools.update_plan.enabled': true,
      model_auto_compact_token_limit: 8192,
      model_reasoning_summary: 'concise',
      model_supports_reasoning_summaries: true,
      'mcp_servers.gugu.required': true,
      'mcp_servers.gugu.omit_tools_from': ['deferred'],
      'features.code_mode.direct_only_tool_namespaces': ['library', 'docs'],
    })
  })

  it.each([
    { env: { GUGU_CODEX_REASONING_SUMMARY: 'verbose' }, message: 'invalid GUGU_CODEX_REASONING_SUMMARY: verbose' },
    { env: { GUGU_CODEX_DIRECT_TOOL_NAMESPACES: '["docs",3]' }, message: 'GUGU_CODEX_DIRECT_TOOL_NAMESPACES must be an array of strings' },
  ])('rejects invalid thread settings before starting Codex ($message)', async ({ env, message }) => {
    const rig = start(env)
    expect(await newThread(rig)).toMatchObject({ message })
    expect(rig.requests()).toEqual([])
  })
})

describe('Codex ACP /goal is codex thread goal', () => {
  // gugu-dev#1644: the host's harness probe keeps a session only for a moment, so the commands this leg implements itself
  // ride the `session/new` answer rather than only the later update (which waits on the skills).
  it('answers session/new with its own commands, /goal and its hint included', async () => {
    const rig = start()
    await rig.reply(rig.send('initialize', { protocolVersion: 2, capabilities: {} }), 'initialize')
    const created = (await rig.reply(rig.send('session/new', { cwd: dir, mcpServers: [] }), 'session/new')) as { availableCommands?: { name: string; input?: unknown }[] }
    expect(created.availableCommands?.map((command) => command.name)).toEqual(['compact', 'goal'])
    expect(created.availableCommands?.find((command) => command.name === 'goal')?.input).toEqual({ type: 'text', hint: expect.stringContaining('--tokens') })
  })

  it('advertises /goal with its token budget argument', async () => {
    const rig = start()
    await openSession(rig)
    const commands = await awaitFact('commands', () => rig.updates.find((update) => update.sessionUpdate === 'available_commands_update'))
    // The client reads commands through the ACP v2 schema, which drops an input that has no `type`.
    const goal = commands.availableCommands?.find((command) => command.name === 'goal')
    expect(goal?.input).toEqual({ type: 'text', hint: expect.stringContaining('--tokens') })
  })

  it('sets the goal with its token budget on codex and shows when codex stops it at the budget', async () => {
    const rig = start()
    const sessionId = await openSession(rig)
    const receipt = await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal --tokens 200k ship the fix') }), 'receipt')
    // Codex keeps the goal, not the line: the receipt asks the host to journal it.
    expect(receipt).toEqual({ messageId: expect.stringMatching(/^goal:/), _meta: { guguUnrecorded: true } })
    expect(rig.goalWire()).toEqual([{ method: 'thread/goal/set', params: {
      threadId: 'th-goal', origin: 'user', objective: 'ship the fix', status: 'active', tokenBudget: 200_000 } }])
    // The receipt follows the set answer's own notice; the budget notice is the last one codex sends. Both are in.
    await awaitFact('budget notice', () => rig.notices().find((title) => title?.startsWith('Goal stopped, token budget reached')))
    expect(rig.notices()).toEqual(['Goal active: 0 / 200,000 tokens', 'Goal stopped, token budget reached: 200,005 / 200,000 tokens'])
    expect(rig.updates.find((update) => update.sessionUpdate === 'user_message')?.content).toEqual(prompt('/goal --tokens 200k ship the fix'))
  })

  it('does not show the set answer\'s older state after a newer one that arrived first', async () => {
    const rig = start({ LATE_SET: '1' })
    const sessionId = await openSession(rig)
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal --tokens 200k ship the fix') }), 'receipt')
    // The receipt is sent only after the late answer was handled, so every notice is already in.
    expect(rig.notices()).toEqual(['Goal active: 0 / 200,000 tokens', 'Goal stopped, token budget reached: 200,005 / 200,000 tokens'])
    const shown = await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal') }), 'show')
    expect(shown).toEqual({ messageId: expect.stringMatching(/^goal:/), _meta: { guguUnrecorded: true } })
    expect(rig.notices().at(-1)).toBe('Goal stopped, token budget reached: 200,005 / 200,000 tokens')
  })

  it('leaves the budget to codex when none is typed, and clears the goal on codex', async () => {
    const rig = start()
    const sessionId = await openSession(rig)
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal ship it') }), 'set')
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal pause') }), 'pause')
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal clear') }), 'clear')
    expect(rig.goalWire().map((entry) => entry.params)).toEqual([
      { threadId: 'th-goal', origin: 'user', objective: 'ship it', status: 'active' },
      { threadId: 'th-goal', origin: 'user', status: 'paused' },
      { threadId: 'th-goal', origin: 'user' },
    ])
    expect(rig.notices()).toEqual(['Goal active: 0 tokens used', 'Goal paused: 0 tokens used', 'Goal cleared'])
  })

  // A goal command is not a turn. The host holds the input's work open until the agent reports idle (#4023 follow-up:
  // bare /goal and /goal clear left a session working for good, with every later message waiting behind them).
  it('ends show, clear and pause where they are, so the next message is answered', async () => {
    const rig = start()
    const sessionId = await openSession(rig)
    for (const [line, ended] of [['/goal', 1], ['/goal clear', 2]] as const) {
      await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt(line) }), line)
      await awaitFact(`${line} ends`, () => rig.states().filter((state) => state === 'idle:end_turn').length === ended || undefined)
    }
    expect(rig.notices()).toEqual(['No goal set', 'No goal set'])
    const next = await rig.reply(rig.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'AFTER_GOAL_SHOW_OK' }] }), 'next message')
    expect(next).toEqual({ messageId: expect.stringMatching(/^user-/) })
    await awaitFact('answer', () => rig.updates.find((update) => update.sessionUpdate === 'agent_message_chunk'))
    await awaitFact('next turn ends', () => rig.states().length === 4 || undefined)
    expect(rig.states()).toEqual(['idle:end_turn', 'idle:end_turn', 'running:', 'idle:end_turn'])

    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal ship it') }), 'set')
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal pause') }), 'pause')
    await awaitFact('pause ends', () => rig.states().length === 5 || undefined)
    // set left the goal active: Codex opens that turn itself and it reports its own end, so set adds none here.
    expect(rig.states()).toEqual(['idle:end_turn', 'idle:end_turn', 'running:', 'idle:end_turn', 'idle:end_turn'])
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal resume') }), 'resume')
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal') }), 'show active goal')
    await awaitFact('show ends', () => rig.states().length === 6 || undefined)
    expect(rig.notices().slice(-3)).toEqual(['Goal paused: 0 tokens used', 'Goal active: 0 tokens used', 'Goal active: 0 tokens used'])
  })

  it('a Stop with no native turn running ends the work it holds', async () => {
    const rig = start()
    const sessionId = await openSession(rig)
    rig.notify('session/cancel', { sessionId })
    await awaitFact('stop ends', () => rig.states().find((state) => state === 'idle:cancelled'))
    const next = await rig.reply(rig.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'after stop' }] }), 'next message')
    expect(next).toEqual({ messageId: expect.stringMatching(/^user-/) })
    await awaitFact('next turn ends', () => rig.states().length === 3 || undefined)
    expect(rig.states()).toEqual(['idle:cancelled', 'running:', 'idle:end_turn'])
  })

  it('refuses a malformed budget without touching codex', async () => {
    const rig = start()
    const sessionId = await openSession(rig)
    const id = rig.send('session/prompt', { sessionId, prompt: prompt('/goal --tokens lots ship it') })
    await rig.reply(id, 'refusal')
    expect(rig.errors.get(id)?.message).toContain('--tokens needs a positive token count')
    expect(rig.goalWire()).toEqual([])
  })

  it('says so when this codex has no goals', async () => {
    const rig = start({ NO_GOALS: '1' })
    const sessionId = await openSession(rig)
    const id = rig.send('session/prompt', { sessionId, prompt: prompt('/goal ship it') })
    await rig.reply(id, 'refusal')
    expect(rig.errors.get(id)?.message).toContain('This Codex version has no /goal')
  })
})

describe('Codex ACP /compact', () => {
  // Codex records the compaction, not the line the person typed; without asking the host to journal it, the turn the
  // record holds has no input and the running turn shown for it never found its copy ("compacting" until the next turn).
  it('asks the host to journal the /compact line, and reports the compaction and the turn ending', async () => {
    const rig = start()
    const sessionId = await openSession(rig)
    const receipt = await rig.reply(rig.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/compact' }] }), 'receipt')
    expect(receipt).toEqual({ messageId: 'compact:turn-compact', _meta: { guguUnrecorded: true } })
    await awaitFact('idle', () => rig.states().includes('idle:end_turn') || undefined)
    expect(rig.updates.filter((update) => update.sessionUpdate === 'compaction_update').map((update) => `${update.compactionId}:${update.status}`))
      .toEqual(['cmp-1:in_progress', 'cmp-1:completed'])
  })
})

describe('Codex ACP goal continuation', () => {
  const idles = (rig: ReturnType<typeof start>) => rig.updates
    .filter((update) => update.sessionUpdate === 'state_update' && update.state === 'idle')
    .map((update) => (update as Update & { _meta?: { guguContinues?: boolean } })._meta?.guguContinues === true)

  async function turnUnderGoal() {
    const rig = start()
    const sessionId = await openSession(rig)
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal ship it') }), 'goal set')
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('first step') }), 'turn')
    await awaitFact('the turn ended', () => idles(rig).length > 0 || undefined, { producer: adapter! })
    return rig
  }

  it('says a turn of an active goal ended with more to follow, then plainly if no turn comes', async () => {
    const rig = await turnUnderGoal()
    expect(idles(rig)).toEqual([true])
    await awaitFact('the plain idle', () => idles(rig).length > 1 || undefined, { producer: adapter! })
    expect(idles(rig)).toEqual([true, false])
  }, 10_000)

  it('ends the continuation when the goal is cleared', async () => {
    const rig = await turnUnderGoal()
    const sessionId = (rig.requests().find(({ method }) => method === 'turn/start')!.params as { threadId: string }).threadId
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('/goal clear') }), 'goal clear')
    await awaitFact('the plain idle', () => idles(rig).at(-1) === false || undefined, { producer: adapter! })
  })
})
