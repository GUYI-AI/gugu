// @@@vitest-environment node
// gugu-dev#1907: a user config.toml that sets `sandbox_mode` leaves Codex reporting no active permission profile. The model
// catalog probe must start its thread the way a Gugu session does, or it reads no permission modes and Auto looks off.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it } from 'vitest'
import { awaitFact } from '../../../support/awaitFact'

const { provider: codex } = await import('../../../../packages/session-plugins/src/agents/impl/codex/index')

const ADAPTER = resolve(__dirname, '../../../../apps/desktop/electron/runtime/codex-app-server-acp.mjs')
// Codex 0.172 measured with the owner's config (sandbox_mode = "danger-full-access"): thread/start answers without an
// active permission profile, while permissionProfile/list still lists the three built-in profiles.
const FAKE_CODEX = `#!/usr/bin/env node
const rl = require('node:readline').createInterface({ input: process.stdin })
rl.on('close', () => process.exit(0))
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined || !m.method) return
  let result = { data: [] }
  if (m.method === 'initialize') result = { userAgent: 'gugu/0.172.0 (Linux; x86_64) unknown (gugu; 0)' }
  if (m.method === 'thread/start') result = { thread: { id: 'thread-probe' }, activePermissionProfile: null }
  if (m.method === 'model/list') result = { data: [{ id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6 Luna', supportedReasoningEfforts: [] }] }
  if (m.method === 'permissionProfile/list') result = { data: [':read-only', ':workspace', ':danger-full-access'].map(id => ({ id, allowed: true })) }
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

async function newSession(meta?: Record<string, unknown>) {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-probe-permission-')))
  const fake = join(dir, 'fake-codex.cjs')
  writeFileSync(fake, FAKE_CODEX)
  chmodSync(fake, 0o755)
  const child = spawn(process.execPath, [ADAPTER], { cwd: dir, env: { ...process.env, GUGU_CODEX_BIN: fake }, stdio: ['pipe', 'pipe', 'pipe'] })
  adapter = child
  const responses = new Map<number, { result?: unknown; error?: unknown }>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line)
    if (m.id !== undefined && !m.method) responses.set(m.id, m)
  })
  let nextId = 0
  const call = async (method: string, params: unknown) => {
    const id = ++nextId
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return awaitFact(method, () => responses.get(id), { producer: child })
  }
  expect((await call('initialize', { protocolVersion: 2, clientCapabilities: {} })).error).toBeUndefined()
  const created = await call('session/new', { cwd: dir, mcpServers: [], ...(meta ? { _meta: meta } : {}) })
  expect(created.error).toBeUndefined()
  const options = (created.result as { configOptions?: Array<{ category: string; options?: Array<{ value: string }> }> }).configOptions ?? []
  return options.find(option => option.category === 'mode')?.options?.map(option => option.value) ?? null
}

it('without the session permission a probe thread under the user default has no mode list (the bug)', async () => {
  expect(await newSession()).toBeNull()
})

it('the catalog probe sends the Edit session permission, so the modes (Auto among them) are read', async () => {
  const meta = codex.behavior.acp?.catalogProbeSessionMeta
  expect(meta).toEqual({ guguCodex: { permissionProfile: ':workspace', threadStart: { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write' } } })
  expect(await newSession(meta)).toEqual([':read-only', ':workspace', ':danger-full-access', 'auto-review'])
})
