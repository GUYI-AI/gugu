// @@@vitest-environment node
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'
import { awaitFact } from '../../../support/awaitFact'
import { CODEX_PREPARATION_PREFIX, parseCodexPreparation } from '../../../../packages/core/src/local/codex-initialize.mjs'
import { cachedFixtureExecutable } from '../../../support/cachedFixtureExecutable'

const bridge = resolve('apps/desktop/electron/runtime/codex-app-server-acp.mjs')
const native = cachedFixtureExecutable('codex-account-preparation.cjs', `#!/usr/bin/env node
const fs = require('node:fs')
if (process.argv.slice(2).join(' ') === 'debug models --bundled') {
  const record = method => fs.appendFileSync(process.env.FIXTURE_RECORD, JSON.stringify({ method, pid: process.pid }) + '\\n')
  if (process.env.FIXTURE_CATALOG === 'stuck') {
    process.on('SIGTERM', () => {})
    setInterval(() => {}, 1000)
  } else {
    process.stdin.once('end', () => process.stdout.write('{"models":[]}'))
    process.stdin.resume()
  }
  record('catalog')
  return
}
const rl = require('node:readline').createInterface({ input: process.stdin })
const out = message => process.stdout.write(JSON.stringify(message) + '\\n')
let reads = 0
rl.on('close', () => process.exit(0))
rl.on('line', line => {
  const m = JSON.parse(line)
  fs.appendFileSync(process.env.FIXTURE_RECORD, JSON.stringify({ method: m.method, pid: process.pid }) + '\\n')
  if (m.method === 'account/read') {
    reads++
    const failure = process.env.FIXTURE_FAILURE
    if (failure === 'other') return out({ id: m.id, error: { code: -32603, message: 'different internal failure' } })
    if (failure === 'auth') return out({ id: m.id, error: { code: -32000, message: 'Authentication required' } })
    if (reads <= Number(process.env.FIXTURE_TIMEOUTS)) return out({ id: m.id, error: { code: -32603, message: 'workspace routing discovery timed out' } })
    return out({ id: m.id, result: { requiresOpenaiAuth: true, account: { type: 'apiKey' } } })
  }
  if (['thread/start', 'thread/resume', 'thread/fork'].includes(m.method)) return out({ id: m.id, result: { thread: { id: 'thread', turns: [] }, model: 'model', reasoningEffort: 'medium' } })
  if (m.method === 'model/list') return out({ id: m.id, result: { data: [{ id: 'model', model: 'model', displayName: 'Model', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }] } })
  if (m.id !== undefined) out({ id: m.id, result: { data: [] } })
})
`)

type Answer = { result?: unknown; error?: { code: number; message: string } }

function start(failure = '', timeouts = 2, catalog?: 'stdin' | 'stuck') {
  const root = mkdtempSync(join(tmpdir(), 'codex-account-preparation-'))
  const record = join(root, 'rpc.jsonl')
  const child = spawn(process.execPath, [bridge], { env: {
    PATH: process.env.PATH ?? '', GUGU_CODEX_BIN: native, CODEX_HOME: join(root, 'codex'),
    GUGU_HOME: join(root, 'home'), GUGU_USER_DATA_DIR: join(root, 'user-data'),
    ...(catalog && { FIXTURE_CATALOG: catalog, GUGU_PLATFORM_MODELS: JSON.stringify([{ id: 'model', efforts: [] }]) }),
    FIXTURE_RECORD: record, FIXTURE_TIMEOUTS: String(timeouts), FIXTURE_FAILURE: failure,
  }, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = once(child, 'exit')
  const pending = new Map<number, (answer: Answer) => void>()
  const progress: unknown[] = []
  let prepared!: () => void
  const retrying = new Promise<void>(resolve => { prepared = resolve })
  createInterface({ input: child.stderr }).on('line', line => {
    if (!line.startsWith(CODEX_PREPARATION_PREFIX)) return
    const value = parseCodexPreparation(line)
    progress.push(value)
    if (value && value.attempt >= 2) prepared()
  })
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line)
    if (message.id !== undefined && !message.method) pending.get(message.id)?.(message)
  })
  let id = 0
  const request = (method: string, params: unknown) => new Promise<Answer>(resolve => {
    pending.set(++id, resolve)
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  })
  let closing: Promise<unknown> | undefined
  return { request, progress, retrying, close() {
    if (!closing) { child.stdin.end(); closing = exited }
    return closing
  },
    started: () => awaitFact('Codex recorded the local catalog request', () =>
      existsSync(record) && readFileSync(record, 'utf8').endsWith('\n') ? true : undefined, { producer: child }),
    records: () => readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string; pid: number }),
    dispose: () => rmSync(root, { recursive: true, force: true }) }
}

describe('Codex account preparation through the ACP bridge', () => {
  it('closes the catalog launcher input and resumes the original thread once, sharing the prefetched read', async () => {
    const h = start('', 0, 'stdin')
    try {
      await h.request('initialize', { protocolVersion: 2 })
      expect(await h.request('session/resume', { cwd: tmpdir(), mcpServers: [], sessionId: 'thread' }))
        .toMatchObject({ result: expect.anything() })
      const methods = h.records().map(row => row.method)
      expect(methods.filter(method => ['catalog', 'initialize', 'thread/start', 'thread/resume'].includes(method)))
        .toEqual(['catalog', 'initialize', 'thread/resume'])
    } finally { await h.close(); h.dispose() }
  })

  it('joins a hung catalog probe on shutdown even when the launcher ignores SIGTERM', async () => {
    const h = start('', 0, 'stuck')
    try {
      await h.request('initialize', { protocolVersion: 2 })
      void h.request('session/resume', { cwd: tmpdir(), mcpServers: [], sessionId: 'thread' })
      await h.started()
      await h.close()
      const rows = h.records()
      expect(rows).toEqual([{ method: 'catalog', pid: expect.any(Number) }])
      expect(() => process.kill(rows[0]!.pid, 0)).toThrow()
    } finally { await h.close(); h.dispose() }
  })

  it.each(['session/new', 'session/resume', 'session/fork'])('%s retries only the account read before opening the thread once', async method => {
    const h = start()
    try {
      await h.request('initialize', { protocolVersion: 2 })
      expect(await h.request(method, { cwd: tmpdir(), mcpServers: [], sessionId: 'thread' })).toMatchObject({ result: expect.anything() })
      const rows = h.records()
      expect(new Set(rows.map(row => row.pid)).size).toBe(1)
      expect(rows.filter(row => row.method === 'initialize')).toHaveLength(1)
      expect(rows.filter(row => row.method === 'account/read')).toHaveLength(3)
      expect(rows.filter(row => /^thread\/(start|resume|fork)$/.test(row.method))).toHaveLength(1)
      expect(h.progress).toContainEqual(expect.objectContaining({ phase: 'preparing', attempt: 3 }))
      expect(h.progress.at(-1)).toBeNull()
    } finally { await h.close(); h.dispose() }
  })

  it('ends the start with the native timeout when every read times out, opening no thread', async () => {
    const h = start('', 100)
    try {
      await h.request('initialize', { protocolVersion: 2 })
      expect(await h.request('session/new', { cwd: tmpdir(), mcpServers: [] }))
        .toMatchObject({ error: { code: -32603, message: 'workspace routing discovery timed out' } })
      const rows = h.records()
      expect(rows.filter(row => row.method === 'account/read')).toHaveLength(3)
      expect(rows.some(row => /^thread\/(start|resume|fork)$/.test(row.method))).toBe(false)
      expect(h.progress.at(-1)).toBeNull()
    } finally { await h.close(); h.dispose() }
  })

  it.each(['other', 'auth'])('keeps a %s refusal terminal without retrying or opening a thread', async failure => {
    const h = start(failure)
    try {
      await h.request('initialize', { protocolVersion: 2 })
      expect(await h.request('session/new', { cwd: tmpdir(), mcpServers: [] })).toMatchObject({ error: {
        code: failure === 'auth' ? -32000 : -32603,
        message: failure === 'auth' ? 'Authentication required' : 'different internal failure',
      } })
      const rows = h.records()
      expect(rows.filter(row => row.method === 'account/read')).toHaveLength(1)
      expect(rows.some(row => /^thread\/(start|resume|fork)$/.test(row.method))).toBe(false)
    } finally { await h.close(); h.dispose() }
  })

  it('exits with its native process when the host cancels during account preparation', async () => {
    const h = start('', 100)
    try {
      await h.request('initialize', { protocolVersion: 2 })
      void h.request('session/resume', { cwd: tmpdir(), mcpServers: [], sessionId: 'thread' })
      await h.retrying
      await h.close()
      const rows = h.records()
      expect(rows.some(row => /^thread\/(start|resume|fork)$/.test(row.method))).toBe(false)
      for (const pid of new Set(rows.map(row => row.pid))) {
        expect(() => process.kill(pid, 0)).toThrow()
      }
    } finally { await h.close(); h.dispose() }
  })
})
