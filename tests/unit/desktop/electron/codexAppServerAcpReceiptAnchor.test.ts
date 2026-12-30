// @@@vitest-environment node
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { awaitFact } from '../../../support/awaitFact'
import { cachedFixtureExecutable } from '../../../support/cachedFixtureExecutable'

// The record marks a turn's leading input with the turn's id (`task_started.turn_id`, codex-jsonl.ts). The live prompt
// carries the same point from its receipt on, not only from the turn's end, so the running turn and the record's copy of
// it can be told apart while it runs. A fake app-server stands in for codex; the wire is read unmodified.

const ADAPTER = resolve(__dirname, '../../../../apps/desktop/electron/runtime/codex-app-server-acp.mjs')

const FAKE_CODEX = `#!/usr/bin/env node
const rl = require('node:readline').createInterface({ input: process.stdin })
rl.on('close', () => process.exit(0))
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let turnSeq = 0
let interruptFailure = false
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined || !m.method) return
  if (['thread/start', 'thread/resume', 'thread/fork'].includes(m.method)) {
    const mode = process.env.HISTORY_MODE
    return out({ id: m.id, result: { thread: { id: 'th-anchor', path: process.env.NATIVE_RECORD_PATH, ...(mode ? { historyMode: mode } : {}) }, model: 'm' } })
  }
  if (m.method === 'turn/start') {
    const turnId = 'turn-' + (++turnSeq)
    out({ method: 'item/started', params: { threadId: 'th-anchor', turnId, item: { type: 'userMessage', id: 'user-' + m.id, clientId: m.params.clientUserMessageId, content: m.params.input } } })
    out({ id: m.id, result: { turn: { id: turnId, status: 'inProgress' } } })
    out({ method: 'turn/started', params: { threadId: 'th-anchor', turn: { id: turnId, status: 'inProgress' } } })
    const directive = m.params.input.find((part) => part.type === 'text' && part.text.startsWith('OUTCOME '))
    if (directive) {
      const { retry, items = [], notifications = [], ...completion } = JSON.parse(directive.text.slice('OUTCOME '.length))
      interruptFailure = completion.failFirstInterrupt === true
      for (const { method, params } of notifications) {
        out({ method, params: { threadId: 'th-anchor', turnId, ...params } })
      }
      for (const item of items) {
        out({ method: 'item/completed', params: { threadId: 'th-anchor', turnId, item } })
      }
      return retry
        ? out({ method: 'error', params: { threadId: 'th-anchor', turnId, willRetry: true, error: retry } })
        : out({ method: 'turn/completed', params: { threadId: 'th-anchor', turn: { id: turnId, ...completion } } })
    }
    if (JSON.stringify(m.params.input ?? '').includes('FINISH')) {
      out({ method: 'turn/completed', params: { threadId: 'th-anchor', turn: { id: turnId, status: 'completed' } } })
    }
    return
  }
  if (m.method === 'turn/interrupt') {
    if (interruptFailure) {
      interruptFailure = false
      return out({ id: m.id, error: { code: -32603, message: 'fixture interrupt rejected' } })
    }
    out({ id: m.id, result: {} })
    return out({ method: 'turn/completed', params: { threadId: 'th-anchor', turn: { id: m.params.turnId, status: 'interrupted' } } })
  }
  out({ id: m.id, result: { data: [] } })
})
`

type Update = { sessionUpdate: string; state?: string; stopReason?: string; _meta?: { guguRevert?: { before?: string } } }

let dir = ''
let adapter: ChildProcessWithoutNullStreams | null = null

afterEach(async () => {
  const child = adapter
  adapter = null
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((done) => child.once('exit', done))
    child.kill('SIGTERM')
    await exited
  }
  if (dir) rmSync(dir, { recursive: true, force: true })
})

function start(historyMode: string | undefined, recordPath?: string, preload: string[] = []) {
  const raw = join(tmpdir(), `codex-receipt-anchor-${process.pid}-${Date.now()}`)
  mkdirSync(raw, { recursive: true })
  dir = realpathSync(raw)
  const fake = cachedFixtureExecutable('fake-codex.cjs', FAKE_CODEX)
  const child = spawn(process.execPath, [...preload, ADAPTER], {
    cwd: dir,
    env: {
      ...process.env,
      GUGU_HOME: join(dir, 'gugu-home'),
      GUGU_USER_DATA_DIR: join(dir, 'user-data'),
      CODEX_HOME: join(dir, 'codex-home'),
      GUGU_CODEX_BIN: fake,
      ...(recordPath ? { NATIVE_RECORD_PATH: recordPath } : {}),
      ...(historyMode ? { HISTORY_MODE: historyMode } : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  adapter = child
  const responses = new Map<number, unknown>()
  let diagnostics = ''
  child.stderr.on('data', chunk => { diagnostics += chunk.toString() })
  const updates: Update[] = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line)
    if (m.id !== undefined && !m.method) responses.set(m.id, m.error ?? m.result)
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
  const idle = () => updates.filter((update) => update.sessionUpdate === 'state_update' && update.state === 'idle')
  const cancel = (sessionId: string) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }) + '\n')
  return { send, reply, updates, idle, cancel, diagnostics: () => diagnostics }
}

async function openSession(rig: ReturnType<typeof start>) {
  await rig.reply(rig.send('initialize', { protocolVersion: 2, capabilities: {} }), 'initialize')
  const created = (await rig.reply(rig.send('session/new', { cwd: dir, mcpServers: [] }), 'session/new')) as { sessionId: string }
  return created.sessionId
}

const prompt = (text: string) => [{ type: 'text', text }]

it('relays native image generation start and saved output under the same call ID', async () => {
  const rig = start('paginated')
  const sessionId = await openSession(rig)
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
  const root = join(dir, 'codex-home', 'generated_images', sessionId)
  const savedPath = join(root, 'image-1.png')
  mkdirSync(root, { recursive: true })
  writeFileSync(savedPath, Buffer.from(pixel, 'base64'))
  const item = { type: 'imageGeneration', id: 'image-1' }
  const notifications = [{ method: 'item/started', params: { item: { ...item, status: 'in_progress' } } }]
  const items = [{ ...item, status: 'completed', fileId: 'file-native', savedPath }]
  await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt(`OUTCOME ${JSON.stringify({ status: 'completed', notifications, items })}`) }), 'receipt')
  await awaitFact('turn end', () => rig.idle()[0])
  const updates = rig.updates.filter(update => update.sessionUpdate === 'tool_call_update')
  expect(updates).toMatchObject([
    { toolCallId: 'image-1', title: 'image_gen.imagegen', status: 'in_progress' },
    { toolCallId: 'image-1', title: 'image_gen.imagegen', status: 'completed', content: [
      { type: 'content', content: { type: 'image', mimeType: 'image/png', data: pixel } },
    ] },
  ])
})

describe('Codex ACP prompt receipt carries the turn it opened', () => {
  it.each(['new', 'resume', 'fork'])('reports the actual rollout returned by native session/%s', async operation => {
    const path = join(tmpdir(), 'rollout-2026-12-03T00-00-00-th-anchor.jsonl');
    const rig = start('paginated', path);
    await rig.reply(rig.send('initialize', { protocolVersion: 2, capabilities: {} }), 'initialize');
    const result = await rig.reply(rig.send(`session/${operation}`, {
      cwd: dir, mcpServers: [], sessionId: 'th-anchor', _meta: { history: { replay: false } },
    }), 'native location');
    expect(result).toMatchObject({ _meta: { guguTranscript: { providerSessionId: 'th-anchor', path } } });
  });
  // @@@one-file-one-path: Windows Codex names a resumed rollout in the verbatim form.
  it('reports a rollout named in the Windows verbatim form plainly', async () => {
    const file = String.raw`C:\Users\g\.codex\sessions\rollout-2026-12-26T12-52-15-th-anchor.jsonl`;
    const rig = start('paginated', '\\\\?\\' + file);
    await rig.reply(rig.send('initialize', { protocolVersion: 2, capabilities: {} }), 'initialize');
    const result = await rig.reply(rig.send('session/resume', {
      cwd: dir, mcpServers: [], sessionId: 'th-anchor', _meta: { history: { replay: false } },
    }), 'native location');
    expect(result).toMatchObject({ _meta: { guguTranscript: { providerSessionId: 'th-anchor', path: file } } });
  });
  it('puts the turn id on the receipt while the turn is still running', async () => {
    const rig = start('paginated')
    const sessionId = await openSession(rig)
    const receipt = await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('HOLD') }), 'receipt')
    expect(receipt).toEqual({ messageId: expect.stringMatching(/^user-/), _meta: { guguRevert: { before: 'turn-1' } } })
    expect(rig.idle()).toEqual([])
  })

  it('gives the receipt the same point the turn ends with', async () => {
    const rig = start('paginated')
    const sessionId = await openSession(rig)
    const receipt = await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('FINISH') }), 'receipt') as Update
    const ended = await awaitFact('turn end', () => rig.idle()[0])
    expect(ended).toMatchObject({ stopReason: 'end_turn', _meta: { guguRevert: { before: 'turn-1' } } })
    expect(receipt._meta).toEqual(ended._meta)
  })

  it('keeps a bare receipt on a thread whose history cannot be reverted', async () => {
    const rig = start('legacy')
    const sessionId = await openSession(rig)
    const receipt = await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('FINISH') }), 'receipt')
    expect(receipt).toEqual({ messageId: expect.stringMatching(/^user-/) })
    const ended = await awaitFact('turn end', () => rig.idle()[0])
    expect(ended._meta).toBeUndefined()
  })
})

describe('Codex ACP turn completion', () => {
  async function completeWith(native: object, historyMode = 'paginated') {
    const rig = start(historyMode)
    const sessionId = await openSession(rig)
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt(`OUTCOME ${JSON.stringify(native)}`) }), 'receipt')
    return awaitFact('turn end', () => rig.idle()[0])
  }

  it('bounds a retry even when Codex sends no more notifications', async () => {
    // Shorten just the retry window in the bridge child. No environment switch in production.
    const clock = 'const timer = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...args) => timer(fn, ms === 300000 ? 5 : ms, ...args)'
    const rig = start('paginated', undefined, ['--import', 'data:text/javascript,' + encodeURIComponent(clock)])
    const sessionId = await openSession(rig)
    const retry = { message: 'Reconnecting... waiting for network' }
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt(`OUTCOME ${JSON.stringify({ retry })}`) }), 'receipt')
    expect(await awaitFact('retry budget exhausted', () => rig.idle()[0])).toMatchObject({
      stopReason: 'error', error: { message: expect.stringContaining(retry.message) }, _meta: { guguRevert: { before: 'turn-1' } },
    })
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt('FINISH') }), 'next receipt')
    expect(await awaitFact('next turn', () => rig.idle()[1])).toMatchObject({ stopReason: 'end_turn' })
    expect(rig.idle()).toHaveLength(2)
  })

  it('keeps the bridge usable if a refused key could not be interrupted', async () => {
    const rig = start('paginated')
    const sessionId = await openSession(rig)
    const retry = { message: 'Refused', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } } }
    const text = 'OUTCOME ' + JSON.stringify({ retry, failFirstInterrupt: true })
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt(text) }), 'receipt')
    await awaitFact('native error reported', () => rig.diagnostics().includes('fixture interrupt rejected'))
    expect(rig.idle()).toEqual([])
    rig.cancel(sessionId)
    expect(await awaitFact('turn end', () => rig.idle()[0])).toMatchObject({ stopReason: 'error', error: { message: 'Refused' } })
  })

  it('defaults a missing native status to completed', async () => {
    expect(await completeWith({})).toEqual({
      sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn',
      _meta: { guguRevert: { before: 'turn-1' } },
    })
  })

  it('reports a normal interruption as cancellation', async () => {
    expect(await completeWith({ status: 'interrupted' }, 'legacy')).toEqual({
      sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled',
    })
  })

  it('retains the failure and its HTTP status with its revert point', async () => {
    const error = { message: 'gateway busy', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } }
    expect(await completeWith({ status: 'failed', error })).toEqual({
      sessionUpdate: 'state_update', state: 'idle', stopReason: 'error',
      _meta: { guguRevert: { before: 'turn-1' } },
      error: { code: -32603, message: 'gateway busy', data: { ...error, httpStatusCode: 503 } },
    })
  })

  it.each([
    ['failed', 'local Codex turn failed'],
    ['newStatus', 'unexpected local Codex turn status: newStatus'],
  ])('reports %s with no native error details', async (status, message) => {
    expect(await completeWith({ status }, 'legacy')).toEqual({
      sessionUpdate: 'state_update', state: 'idle', stopReason: 'error',
      error: { code: -32603, message, data: null },
    })
  })

  it.each([
    { details: 'Key denied', retryMessage: 'Reconnecting... 1/5', message: 'Key denied' },
    { details: ' ', retryMessage: 'Reconnecting... 1/5', message: 'Reconnecting... 1/5' },
    { details: undefined, retryMessage: undefined, message: 'local Codex turn failed' },
  ])('reports an interrupted key refusal as "$message"', async ({ details, retryMessage, message }) => {
    const codexErrorInfo = { httpConnectionFailed: { httpStatusCode: 401 } }
    const retry = { additionalDetails: details, message: retryMessage, codexErrorInfo }
    expect(await completeWith({ retry })).toEqual({
      sessionUpdate: 'state_update', state: 'idle', stopReason: 'error',
      _meta: { guguRevert: { before: 'turn-1' } },
      error: { code: -32603, message, data: { message, codexErrorInfo, httpStatusCode: 401 } },
    })
  })
})

describe('Codex ACP tool rows', () => {
  async function reportedTools(rig: ReturnType<typeof start>, items: object[]) {
    const sessionId = await openSession(rig)
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt(`OUTCOME ${JSON.stringify({ items })}`) }), 'receipt')
    await awaitFact('turn end', () => rig.idle()[0])
    return rig.updates.filter((update) => update.sessionUpdate === 'tool_call_update')
  }

  it('projects an image and a terminal without mixing execution output into the tool input', async () => {
    const rig = start('legacy')
    const path = join(dir, 'small.png')
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1sAAAAASUVORK5CYII='
    writeFileSync(path, Buffer.from(png, 'base64'))
    const missing = join(dir, 'missing.png')
    const command = 'printf ok'
    expect(await reportedTools(rig, [
      { type: 'imageView', id: 'picture', path: pathToFileURL(path).href },
      { type: 'imageView', id: 'gone', path: missing },
      { type: 'commandExecution', id: 'cmd', command, status: 'completed', durationMs: 0, cwd: dir, aggregatedOutput: 'ok', exitCode: 0 },
      { type: 'commandExecution', id: 'default-cmd' },
    ])).toEqual([
      { sessionUpdate: 'tool_call_update', toolCallId: 'picture', status: 'completed', title: 'View image', kind: 'read',
        rawInput: { path }, locations: [{ path }], content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: png } }] },
      { sessionUpdate: 'tool_call_update', toolCallId: 'gone', status: 'completed', title: 'View image', kind: 'read',
        rawInput: { path: missing }, locations: [{ path: missing }] },
      { sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'completed', title: command, kind: 'execute',
        rawInput: { command, cwd: dir }, content: [{ type: 'terminal', terminalId: 'cmd' }], _meta: { durationMs: 0 } },
      { sessionUpdate: 'tool_call_update', toolCallId: 'default-cmd', status: 'completed', title: 'Command', kind: 'execute',
        rawInput: {}, content: [{ type: 'terminal', terminalId: 'default-cmd' }] },
    ])
  })

  it('reports MCP content once and keeps an unrendered failure payload', async () => {
    const rig = start('legacy')
    const block = { type: 'text', text: 'copied' }
    const error = { message: 'fixture failure' }
    expect(await reportedTools(rig, [
      { type: 'mcpToolCall', id: 'copied', server: 'fixture', tool: 'copy', arguments: { path: 'a.txt' },
        result: { content: [block] }, status: 'completed' },
      { type: 'mcpToolCall', id: 'failed', server: 'fixture', tool: 'copy', error, status: 'failed' },
      { type: 'unsupported', id: 'unshown' },
    ])).toEqual([
      { sessionUpdate: 'tool_call_update', toolCallId: 'copied', status: 'completed', title: 'mcp__fixture__copy',
        name: 'mcp__fixture__copy', kind: 'other', rawInput: { path: 'a.txt' }, content: [{ type: 'content', content: block }] },
      { sessionUpdate: 'tool_call_update', toolCallId: 'failed', status: 'failed', title: 'mcp__fixture__copy',
        name: 'mcp__fixture__copy', kind: 'other', rawOutput: error },
    ])
  })
})

describe('Codex ACP native notifications', () => {
  async function updatesFrom(notifications: ReadonlyArray<{ method: string; params: object }>) {
    const rig = start('legacy')
    const sessionId = await openSession(rig)
    await rig.reply(rig.send('session/prompt', { sessionId, prompt: prompt(`OUTCOME ${JSON.stringify({ notifications })}`) }), 'receipt')
    await awaitFact('turn end', () => rig.idle()[0])
    return rig.updates
  }

  it('keeps one retry warning per outage and lets the same turn resume', async () => {
    const retry = { method: 'error', params: { willRetry: true, error: { message: 'Reconnecting... waiting for network', additionalDetails: 'Connection failed: error sending request' } } }
    const output = { method: 'item/agentMessage/delta', params: { itemId: 'answer', delta: 'ok' } }
    const updates = await updatesFrom([
      ...Array(8).fill(retry),
      { ...retry, params: { ...retry.params, turnId: 'previous' } },
      output, retry, output,
    ])
    expect(updates.filter(u => u.sessionUpdate === 'notice')).toHaveLength(2)
    const states = updates.filter(u => Object.hasOwn(u._meta ?? {}, 'guguRetrying'))
    expect(states).toMatchObject([
      { _meta: { guguRetrying: { since: expect.any(Number) } } }, { _meta: { guguRetrying: null } },
      { _meta: { guguRetrying: { since: expect.any(Number) } } }, { _meta: { guguRetrying: null } },
    ])
    expect(updates.filter(u => u.state === 'idle')).toMatchObject([{ stopReason: 'end_turn' }])
  })

  it('keeps one warning across numbered reconnects and reports a genuinely new cause', async () => {
    const retries = ['Lost stream', 'Lost stream', 'Connection refused', 'Connection refused']
    const updates = await updatesFrom(retries.map((additionalDetails, index) => ({
      method: 'error', params: { willRetry: true, error: {
        message: `Reconnecting... ${index + 1}/5`, additionalDetails,
      } },
    })))
    expect(updates.filter(u => u.sessionUpdate === 'notice')).toMatchObject([
      { title: 'Reconnecting: Lost stream' }, { title: 'Reconnecting: Connection refused' },
    ])
    expect(updates.filter(u => Object.hasOwn(u._meta ?? {}, 'guguRetrying'))).toHaveLength(2)
  })

  it('clears retry on current-turn output and filters messages from other threads', async () => {
    const updates = await updatesFrom([
      { method: 'error', params: { willRetry: true, error: { message: 'Reconnecting', additionalDetails: 'Temporary link loss' } } },
      { method: 'item/agentMessage/delta', params: { threadId: 'other', itemId: 'foreign', delta: 'foreign text' } },
      { method: 'item/agentMessage/delta', params: { turnId: 'old', itemId: 'old-output', delta: 'older output' } },
      { method: 'item/agentMessage/delta', params: { itemId: 'current-output', delta: 'live output' } },
      { method: 'item/completed', params: { item: { type: 'agentMessage', id: 'current-output', text: 'replayed duplicate' } } },
    ])
    expect(updates.filter((update) => update.sessionUpdate === 'agent_message_chunk'
      || update.sessionUpdate === 'notice' || Object.hasOwn(update._meta ?? {}, 'guguRetrying'))).toEqual([
      { sessionUpdate: 'state_update', state: 'running', _meta: {
        guguRetrying: { since: expect.any(Number), message: 'Reconnecting: Temporary link loss' },
      } },
      { sessionUpdate: 'notice', severity: 'warning', title: 'Reconnecting: Temporary link loss' },
      { sessionUpdate: 'agent_message_chunk', messageId: 'old-output', content: { type: 'text', text: 'older output' } },
      { sessionUpdate: 'state_update', state: 'running', _meta: { guguRetrying: null } },
      { sessionUpdate: 'agent_message_chunk', messageId: 'current-output', content: { type: 'text', text: 'live output' } },
    ])
  })

  it('separates reasoning sections and publishes plans and denied review notices', async () => {
    const updates = await updatesFrom([
      { method: 'item/reasoning/textDelta', params: { itemId: 'reasoning', contentIndex: 0, delta: 'first' } },
      { method: 'item/reasoning/textDelta', params: { itemId: 'reasoning', contentIndex: 0, delta: ' continuation' } },
      { method: 'item/reasoning/summaryTextDelta', params: { itemId: 'reasoning', summaryIndex: 1, delta: 'next' } },
      { method: 'item/completed', params: { item: { type: 'reasoning', id: 'reasoning', summary: ['replayed duplicate'] } } },
      { method: 'turn/plan/updated', params: { plan: [{ step: 'Check results', status: 'inProgress' }, { step: 'Record results', status: 'pending' }] } },
      { method: 'item/autoApprovalReview/completed', params: { action: { toolName: 'fixture-tool' }, review: { status: 'denied', rationale: 'Fixture denial' } } },
    ])
    expect(updates.filter(({ sessionUpdate }) => ['agent_thought_chunk', 'plan', 'notice'].includes(sessionUpdate)))
      .toEqual([
        { sessionUpdate: 'agent_thought_chunk', messageId: 'reasoning', content: { type: 'text', text: 'first' } },
        { sessionUpdate: 'agent_thought_chunk', messageId: 'reasoning', content: { type: 'text', text: ' continuation' } },
        { sessionUpdate: 'agent_thought_chunk', messageId: 'reasoning', content: { type: 'text', text: '\n\nnext' } },
        { sessionUpdate: 'plan', entries: [
          { content: 'Check results', status: 'in_progress', priority: 'medium' },
          { content: 'Record results', status: 'pending', priority: 'medium' },
        ] },
        { sessionUpdate: 'notice', severity: 'warning', title: 'fixture-tool: Fixture denial' },
      ])
  })
})
