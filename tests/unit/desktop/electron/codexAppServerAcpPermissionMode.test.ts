// @@@vitest-environment node
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it } from 'vitest'
import { awaitFact } from '../../../support/awaitFact'
import { cachedFixtureExecutable } from '../../../support/cachedFixtureExecutable'

const ADAPTER = resolve(__dirname, '../../../../apps/desktop/electron/runtime/codex-app-server-acp.mjs')
const FAKE_CODEX = `#!/usr/bin/env node
if (process.argv[2] === 'debug') {
  console.log(JSON.stringify({ models: [] }))
  process.exit(0)
}
const fs = require('node:fs')
const rl = require('node:readline').createInterface({ input: process.stdin })
const catalogPages = JSON.parse(process.env.FIXTURE_MODEL_PAGES ?? 'null')
rl.on('close', () => process.exit(0))
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined || !m.method) return
  fs.appendFileSync(process.env.FIXTURE_RECORD, JSON.stringify(m) + '\\n')
  let result = { data: [] }
  if (m.method === 'initialize') result = { userAgent: 'gugu/0.156.1 (Mac OS 26.5.1; arm64) unknown (gugu; 0)' }
  if (m.method === 'thread/start') result = { thread: { id: 'thread-permission' }, activePermissionProfile: ':danger-full-access', ...(catalogPages ? { model: 'model-a' } : {}) }
  if (m.method === 'model/list') result = catalogPages
    ? catalogPages[m.params.cursor ?? 'first']
    : { data: [{ id: 'model-a', model: 'model-a', displayName: 'Model A', supportedReasoningEfforts: [] }, { id: 'codex-auto-review', model: 'codex-auto-review', displayName: 'Reviewer', supportedReasoningEfforts: [] }] }
  if (m.method === 'thread/resume') result = { thread: { id: m.params.threadId, turns: [] }, model: 'model-b', reasoningEffort: process.env.FIXTURE_RESUMED_EFFORT ?? 'high', activePermissionProfile: ':danger-full-access' }
  if (m.method === 'permissionProfile/list') result = { data: [':read-only', ':workspace', ':danger-full-access', 'custom'].map(id => ({ id, allowed: true })) }
  if (process.env.FIXTURE_RESUMED_EFFORT && m.method === 'thread/settings/update' && m.params.effort === 'high') {
    process.stdout.write(JSON.stringify({ method: 'thread/settings/updated', params: {
      threadId: 'thread-permission', threadSettings: { model: 'model-b', effort: 'persistent' },
    } }) + '\\n')
  }
  if (process.env.FIXTURE_MODEL_SWITCH && m.method === 'thread/settings/update' && m.params.permissions === 'custom') {
    process.stdout.write(JSON.stringify({ method: 'thread/settings/updated', params: {
      threadId: 'thread-permission', threadSettings: { model: 'model-b', modelProvider: 'openai', effort: 'low' },
    } }) + '\\n')
  }
  process.stdout.write(JSON.stringify({ id: m.id, result }) + '\\n')
})
`

let dir = ''
let adapter: ChildProcessWithoutNullStreams | undefined
afterEach(async () => {
  if (adapter && adapter.exitCode === null && adapter.signalCode === null) {
    const closed = new Promise((done) => adapter!.once('close', done))
    adapter.kill('SIGTERM')
    await closed
  }
  if (dir) rmSync(dir, { recursive: true, force: true })
})

async function startBridge(threshold?: string, catalogPages?: Record<string, object>, modelSwitch = false, platformLevels?: string[]) {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-permission-mode-')))
  const fake = cachedFixtureExecutable('fake-codex.cjs', FAKE_CODEX)
  const record = join(dir, 'requests.jsonl')
  writeFileSync(record, '')
  const child = spawn(process.execPath, [ADAPTER], {
    cwd: dir,
    env: {
      ...process.env,
      GUGU_HOME: join(dir, 'gugu-home'),
      GUGU_USER_DATA_DIR: join(dir, 'user-data'),
      GUGU_CODEX_BIN: fake,
      FIXTURE_RECORD: record,
      FIXTURE_RESUMED_EFFORT: platformLevels ? 'persistent' : undefined,
      GUGU_PLATFORM_MODELS: platformLevels ? JSON.stringify([{ id: 'model-b', efforts: platformLevels }]) : undefined,
      FIXTURE_MODEL_PAGES: catalogPages ? JSON.stringify(catalogPages) : undefined,
      FIXTURE_MODEL_SWITCH: modelSwitch ? '1' : undefined,
      GUGU_MODEL_CONTEXT_THRESHOLD: threshold,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  adapter = child
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  const responses = new Map<number, { result?: unknown; error?: { code: number; data?: unknown } }>()
  const updates: Array<{ update?: { sessionUpdate?: string; configOptions?: Array<{ configId: string; currentValue?: string }> } }> = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line)
    if (m.id !== undefined && !m.method) responses.set(m.id, m)
    if (m.method === 'session/update') updates.push(m.params)
  })
  let nextId = 0
  const call = async (method: string, params: unknown) => {
    const id = ++nextId
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n')
    return awaitFact(method, () => responses.get(id), { producer: child })
  }
  const requests = () => readFileSync(record, 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })
  expect((await call('initialize', { protocolVersion: 2, clientCapabilities: {} })).error).toBeUndefined()
  return { call, requests, updates, stderr: () => stderr }
}

it('#2038 publishes a native mid-session model change through ACP without a model selection request', async () => {
  const { call, updates } = await startBridge(undefined, { first: { data: [
    { id: 'model-a' }, { id: 'model-b', supportedReasoningEfforts: ['low'] },
  ] } }, true)
  expect((await call('session/new', { cwd: dir, mcpServers: [] })).result).toMatchObject({
    configOptions: expect.arrayContaining([expect.objectContaining({ configId: 'model', currentValue: 'model-a' })]),
  })
  await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'mode', value: 'custom' })
  await awaitFact('native model change reaches ACP', () => updates.find(({ update }) =>
    update?.sessionUpdate === 'config_option_update' && update.configOptions?.some(option =>
      option.configId === 'model' && option.currentValue === 'model-b')))
})

it.each([
  // [the levels the model switched to lists, the one asked for]
  [['none', 'low', 'medium', 'high', 'xhigh'], 'high'],
  [['none', 'low', 'medium'], 'medium'],
  [['none', 'xhigh'], 'xhigh'],
])('moves a Persistent chat that switches to a model listing %j to %s, never to off by list order', async (levels, sent) => {
  const { call, requests } = await startBridge(undefined, { first: { data: [
    { id: 'model-a', supportedReasoningEfforts: ['low', 'persistent'] }, { id: 'model-b', supportedReasoningEfforts: levels },
  ] } })
  await call('session/new', { cwd: dir, mcpServers: [] })
  await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'effort', value: 'persistent' })
  await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'model', value: 'model-b' })
  expect(requests().filter((m) => m.method === 'thread/settings/update').map((m) => m.params).at(-1))
    .toEqual({ threadId: 'thread-permission', effort: sent })
})

const LEVELLESS_PAGES = { first: { data: [
  { id: 'model-a', supportedReasoningEfforts: ['low', 'high'] }, { id: 'model-b', supportedReasoningEfforts: [] },
] } }
/** `effort: null` leaves codex on the thread's last level; a collaboration mode without one clears it. */
const CLEARED = { threadId: 'thread-permission', collaborationMode: { mode: 'default', settings: { model: 'model-b', reasoning_effort: null, developer_instructions: null } } }

it('names no level for a model switched to that lists none', async () => {
  const { call, requests } = await startBridge(undefined, LEVELLESS_PAGES)
  await call('session/new', { cwd: dir, mcpServers: [] })
  await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'effort', value: 'high' })
  await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'model', value: 'model-b' })
  expect(requests().filter((m) => m.method === 'thread/settings/update').map((m) => m.params).at(-1)).toEqual(CLEARED)
})

it.each([true, false])('restores Persistent only while the new ticket still offers it (%s)', async allowed => {
  const levels = allowed ? ['medium', 'persistent'] : ['medium']
  const { call, requests } = await startBridge(undefined, { first: { data: [
    { id: 'model-b', supportedReasoningEfforts: levels, defaultReasoningEffort: 'medium' },
  ] } }, false, levels)
  expect((await call('session/resume', { sessionId: 'thread-permission', cwd: dir, mcpServers: [] })).error).toBeUndefined()
  const updates = requests().filter(m => m.method === 'thread/settings/update').map(m => m.params)
  expect(updates).toEqual(allowed ? [] : [CLEARED])
})

it('names no level for a thread resumed on a model that lists none', async () => {
  const { call, requests } = await startBridge(undefined, LEVELLESS_PAGES)
  expect((await call('session/resume', { sessionId: 'thread-permission', cwd: dir, mcpServers: [] })).error).toBeUndefined()
  expect(requests().filter((m) => m.method === 'thread/settings/update').map((m) => m.params)).toContainEqual(CLEARED)
})

it('delivers the session compaction threshold in the native thread/start JSON-RPC request', async () => {
  const { call, requests } = await startBridge('8000')
  expect((await call('session/new', { cwd: dir, mcpServers: [] })).error).toBeUndefined()
  expect(requests()).toContainEqual(expect.objectContaining({
    method: 'thread/start',
    params: expect.objectContaining({
      config: expect.objectContaining({ model_auto_compact_token_limit: 8_000 }),
    }),
  }))
})

it('hot-switches approval policy with each builtin profile while preserving native custom profiles', async () => {
  const { call, requests } = await startBridge()
  const settings = () => requests().filter((m) => m.method === 'thread/settings/update').map((m) => m.params)
  expect((await call('session/new', {
    cwd: dir, mcpServers: [],
    _meta: { guguCodex: { permissionProfile: ':danger-full-access', threadStart: { approvalPolicy: 'never', sandbox: 'danger-full-access' } } },
  })).error).toBeUndefined()
  expect(requests().find((m) => m.method === 'thread/start')?.params.config).not.toHaveProperty('model_auto_compact_token_limit')
  for (const [profile, approvalPolicy] of [
    ['auto-review', 'on-request'],
    [':danger-full-access', 'never'],
    [':read-only', 'on-request'],
  ]) {
    const response = await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'mode', value: profile })
    expect(response.error).toBeUndefined()
    expect(settings().at(-1)).toEqual({ threadId: 'thread-permission', permissions: profile === 'auto-review' ? ':workspace' : profile, approvalPolicy, approvalsReviewer: profile === 'auto-review' ? 'auto_review' : 'user' })
  }
  // Codex's own workspace profile is no Gugu tier (Codex has no edits-only tier): passed through like a custom one.
  expect((await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'mode', value: ':workspace' })).error).toBeUndefined()
  expect(settings().at(-1)).toEqual({ threadId: 'thread-permission', permissions: ':workspace' })
  expect((await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'mode', value: 'custom' })).error).toBeUndefined()
  expect(settings().at(-1)).toEqual({ threadId: 'thread-permission', permissions: 'custom' })
  const before = settings()
  expect((await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'mode', value: 'missing' })).error?.code).toBe(-32602)
  expect(settings()).toEqual(before)
  const missingModel = await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'model', value: 'retired-model' })
  expect(missingModel.error).toMatchObject({ code: -32602, data: {
    kind: 'model-unavailable', requestedValue: 'retired-model',
  } })
  expect(settings()).toEqual(before)
  expect((await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'mode', value: ':read-only' })).error).toBeUndefined()
  const selected = await call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId: 'model', value: 'model-a' })
  expect(selected.error).toBeUndefined()
  const options = (selected.result as { configOptions: Array<{ category: string; options: Array<{ value: string }> }> }).configOptions
  expect(options.find(option => option.category === 'model')?.options.map(option => option.value)).toEqual(['model-a'])
  expect(settings().at(-1)).toEqual({ threadId: 'thread-permission', model: 'model-a' })
})

it('publishes the visible models and their options across native catalog pages', async () => {
  const { call, requests } = await startBridge(undefined, {
    first: {
      data: [null, 3, {}, { id: 'codex-auto-review' }, { id: 'hidden-model', hidden: true }, {
        id: ' model-a ',
        displayName: ' Model A ',
        description: 'First model',
        supportedReasoningEfforts: [{ reasoningEffort: ' high ' }, 'low', null, ''],
        defaultReasoningEffort: ' high ',
        serviceTiers: [{ id: 'priority' }],
      }],
      next_cursor: ' next ',
    },
    next: { models: [{ model: 'model-b', displayName: '  ', supportedReasoningEfforts: {} }], nextCursor: '  ' },
  })
  const created = await call('session/new', { cwd: dir, mcpServers: [] })
  expect(created.error).toBeUndefined()
  expect(requests().filter(({ method }) => method === 'model/list').map(({ params }) => params))
    .toEqual([{ limit: 100 }, { cursor: 'next', limit: 100 }])
  expect(created.result).toMatchObject({ configOptions: expect.arrayContaining([
    { configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'model-a',
      options: [
        { value: 'model-a', name: 'Model A', description: 'First model', _meta: { 'gugu:fast-supported': true } },
        { value: 'model-b', name: 'model-b', _meta: { 'gugu:fast-supported': false } },
      ] },
    { configId: 'effort', name: 'Reasoning effort', category: 'thought_level', type: 'select', currentValue: 'high',
      options: [{ value: 'high', name: 'high' }, { value: 'low', name: 'low' }] },
    expect.objectContaining({ configId: 'fast', currentValue: 'off' }),
  ]) })
})

it('stops a repeating model cursor and leaves an otherwise usable session', async () => {
  const { call, requests, stderr } = await startBridge(undefined, {
    first: { data: [{ id: 'model-a' }], nextCursor: 'repeat' },
    repeat: { items: [], nextCursor: 'repeat' },
  })
  const created = await call('session/new', { cwd: dir, mcpServers: [] })
  expect(created.error).toBeUndefined()
  expect(created.result).toMatchObject({ sessionId: 'thread-permission' })
  const options = (created.result as { configOptions: Array<{ configId: string }> }).configOptions
  expect(options.map(({ configId }) => configId)).not.toContain('model')
  expect(requests().filter(({ method }) => method === 'model/list')).toHaveLength(21)
  await awaitFact('model catalog failure', () => stderr().includes('local Codex model/list pagination did not terminate') || undefined)
})

it('confirms the selected target before enabling Fast in the existing ACP config path', async () => {
  const { call } = await startBridge(undefined, {
    first: {
      data: [
        { id: 'model-a', displayName: 'Model A' },
        { id: 'model-b', displayName: 'Model B', serviceTiers: [{ id: 'priority' }] },
      ],
    },
  })
  const config = (configId: string, value: string) =>
    call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId, value })
  expect((await call('session/new', { cwd: dir, mcpServers: [] })).error).toBeUndefined()
  expect((await config('fast', 'on')).error).toMatchObject({ code: -32602 })
  expect((await config('model', 'model-b')).result).toMatchObject({ configOptions: expect.arrayContaining([
    expect.objectContaining({ configId: 'model', currentValue: 'model-b' }),
    expect.objectContaining({ configId: 'fast', currentValue: 'off' }),
  ]) })
  expect((await config('fast', 'on')).result).toMatchObject({ configOptions: expect.arrayContaining([
    expect.objectContaining({ configId: 'model', currentValue: 'model-b' }),
    expect.objectContaining({ configId: 'fast', currentValue: 'on' }),
  ]) })
})

it('sends the catalog’s literal Persistent value and does not carry it onto an unoffered model', async () => {
  const { call, requests } = await startBridge(undefined, { first: { data: [
    { id: 'model-a', supportedReasoningEfforts: ['medium', 'ultra', 'persistent'], defaultReasoningEffort: 'medium' },
    { id: 'model-b', supportedReasoningEfforts: ['high'], defaultReasoningEffort: 'high' },
  ] } }, false, ['high'])
  const options = (currentValue: string, values: string[]) => ({
    configOptions: expect.arrayContaining([expect.objectContaining({
      configId: 'effort', currentValue, options: values.map(value => ({ value, name: value })),
    })]),
  })
  expect((await call('session/new', { cwd: dir, mcpServers: [] })).result)
    .toMatchObject(options('medium', ['medium', 'ultra', 'persistent']))
  const select = (configId: string, value: string) =>
    call('session/set_config_option', { sessionId: 'thread-permission', type: 'id', configId, value })
  expect((await select('effort', 'persistent')).result).toMatchObject(options('persistent', ['medium', 'ultra', 'persistent']))
  expect((await select('model', 'model-b')).result).toMatchObject(options('high', ['high']))
  expect((await select('effort', 'persistent')).error).toBeDefined()
  expect(requests().filter(r => r.method === 'thread/settings/update').map(r => r.params))
    .toEqual([
      { threadId: 'thread-permission', effort: 'persistent' },
      { threadId: 'thread-permission', model: 'model-b' },
      { threadId: 'thread-permission', effort: 'high' },
    ])
})
