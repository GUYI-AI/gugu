import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { workOnce } from '../../../../apps/desktop/electron/server/managed-host/loop'
import { backendAddress, hostProtocol, Refused, Unavailable, type Command, type Protocol } from '../../../../apps/desktop/electron/server/managed-host/protocol'
import { hostState, privateDirectory } from '../../../../apps/desktop/electron/server/managed-host/state'

let root: string
const controller = new AbortController()
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'gugu-managed-host-')) })
afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const credentials = new Map<string, string>()
  const vault = {
    put: async (slot: string, secret: string) => { credentials.set(slot, secret) },
    get: async (slot: string) => credentials.get(slot)!,
  }
  const state = hostState(root, 'https://fixture.invalid', 'machine', vault)
  const pairing = { device_id: randomUUID(), team_id: randomUUID(), epoch: 1 }
  const command: Command = {
    id: randomUUID(), claim_id: randomUUID(), agent_id: randomUUID(),
    kind: 'run', ttl_ms: 30_000, payload: { prompt: 'private prompt' },
  }
  const api: Protocol = {
    pair: async () => pairing,
    sync: vi.fn(async (record: Parameters<Protocol['sync']>[0]) => ({ epoch: record.epoch, paused: false, items: [] })),
    ack: vi.fn(async () => {}),
    claim: async () => ({ epoch: 1, command }),
    renew: vi.fn(async () => 30_000),
    infer: vi.fn(async () => 'answer'),
    complete: vi.fn(async () => {}),
  }
  async function open() {
    const registration = await state.prepare('a'.repeat(32))
    registration.finish(pairing)
    return state.open()
  }
  return { state, pairing, command, api, open, vault }
}

it('pairs over loopback and uses only the leased command identity for inference and a final answer for completion', async () => {
  const { state, pairing, command } = fixture()
  const calls: { path: string; input: Record<string, unknown>; action: string; profile?: string | string[] }[] = []
  const server = createServer(async (request, response) => {
    let json = ''
    for await (const chunk of request) json += chunk
    const body = JSON.parse(json)
    const action = body.p_action ?? 'inference'
    calls.push({ path: request.url!, action, input: body.p_input ?? body, profile: request.headers['content-profile'] })
    const data: Record<string, unknown> = {
      pair: pairing, sync: { epoch: 2, paused: false, items: [] },
      claim: { epoch: 2, command }, renew: { epoch: 2, ttl_ms: 30_000 },
      inference: { answer: 'done', transcript: 'never forward this' }, complete: { epoch: 2, ttl_ms: 0 },
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(data[action]))
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected loopback address')
    const api = hostProtocol(`http://127.0.0.1:${address.port}`, 'public', 'fixture', { fetch: globalThis.fetch })
    const pairingKey = await state.prepare('b'.repeat(32))
    const secret = pairingKey.secret
    expect(secret).toMatch(/^[0-9a-f]{64}$/)
    const args = { machine_id: 'm', hostname: 'office-mac', platform: 'darwin', code: 'b'.repeat(32), label: 'office', via: 'ssh', secret } as const
    pairingKey.finish(await api.pair(args, controller.signal))
    const host = await state.open()
    await expect(workOnce(api, host, controller.signal)).resolves.toBe('done')
    expect((await state.open()).record.epoch).toBe(2)
    expect(calls.map(c => c.action)).toEqual(['pair', 'sync', 'claim', 'inference', 'renew', 'complete'])
    expect(calls[0]).toMatchObject({ path: '/rest/v1/rpc/managed_host', profile: 'fixture' })
    expect(calls[0].input).toEqual({ ...args, isolated: true })
    const authorization = { epoch: 2, id: command.id, claim_id: command.claim_id, device_id: pairing.device_id, secret }
    expect(calls[3].path).toBe('/functions/v1/managed-inference')
    expect(calls[3].input).toEqual(authorization)
    expect(calls[5].input).toEqual({ ...authorization, ok: true, answer: 'done' })
    expect(JSON.stringify(calls)).not.toContain('private prompt')
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.json'))
    expect(files).toHaveLength(2)
    for (const file of files) {
      expect(readFileSync(join(root, file), 'utf8')).not.toContain(secret)
      expect(statSync(join(root, file)).mode & 0o077).toBe(0)
    }
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})

it('does not change an existing binding, copy personal data or reuse its credential on another backend', async () => {
  const { state, pairing, vault } = fixture()
  const first = await state.prepare('a'.repeat(32))
  const retry = await state.prepare('a'.repeat(32))
  expect(retry.secret).toBe(first.secret)
  const next = await state.prepare('b'.repeat(32))
  expect(next.secret).not.toBe(first.secret)
  expect(() => retry.finish(pairing)).toThrow(Refused)
  next.finish(pairing)
  await expect(state.prepare('a'.repeat(32))).rejects.toThrow(Refused)
  await expect(hostState(root, 'https://another.invalid', 'machine', vault).open()).rejects.toThrow(Refused)
  symlinkSync(root, join(root, 'fake'), 'dir')
  expect(() => privateDirectory(root, 'fake')).toThrow(Refused)
  expect(() => backendAddress('http://example.org')).toThrow(Refused)
  expect(() => backendAddress('https://wrong:account@example.org')).toThrow(Refused)
})

it('refuses arbitrary commands, stale credentials, invalid answer shapes and error bodies containing secrets', async () => {
  const { open, command } = fixture()
  const { record } = await open()
  const reply = (value: object, status = 200) => hostProtocol('https://fixture.invalid', 'public', 'fixture', {
    fetch: async (_input, init) => {
      expect(init?.redirect).toBe('error')
      return Response.json(value, { status })
    },
  })
  for (const body of [
    { epoch: 0, command: null },
    { epoch: 1, command: { ...command, kind: 'run-shell' } },
    { epoch: 1, command: { ...command, id: '../personal' } },
    { epoch: 1, command: { ...command, payload: { prompt: 'x', cwd: '/private' } } },
  ]) await expect(reply(body).claim(record, controller.signal)).rejects.toThrow(Refused)
  await expect(reply({ answer: null }).infer(record, command, controller.signal)).rejects.toThrow(Refused)
  await expect(reply({ secret: record.secret }, 403).claim(record, controller.signal)).rejects.toThrow('Host authorization refused')
})

it('acknowledges stopped assignments on a paused device without claiming work', async () => {
  const { open, pairing } = fixture()
  const host = await open()
  const item = { case_id: randomUUID(), kind: 'device', id: pairing.device_id, revision: 2, action: 'pause' }
  const calls: unknown[] = []
  const api = hostProtocol('https://fixture.invalid', 'public', 'fixture', {
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body))
      calls.push(body)
      return Response.json(body.p_action === 'sync' ? { epoch: 2, paused: true, items: [item] } : { epoch: 2 })
    },
  })
  await expect(workOnce(api, host, controller.signal)).resolves.toBe('idle')
  const { case_id, kind, id, revision } = item
  const proof = { device_id: pairing.device_id, secret: host.record.secret }
  expect(calls).toEqual([
    { p_action: 'sync', p_input: { ...proof, epoch: 1 } },
    { p_action: 'ack', p_input: { ...proof, epoch: 2, case_id, kind, id, revision } },
  ])
})

it('never syncs a second host loop while a live turn is in flight', async () => {
  const { open, api } = fixture()
  const host = await open()
  api.infer = async () => {
    await expect(workOnce(api, host, controller.signal)).rejects.toThrow(Unavailable)
    return 'done'
  }
  await expect(workOnce(api, host, controller.signal)).resolves.toBe('done')
  expect(api.sync).toHaveBeenCalledOnce()
  expect(api.ack).not.toHaveBeenCalled()
})

it('returns to sync after authorization changes between polls and never executes a pending receipt', async () => {
  const { open, api, command } = fixture()
  const host = await open()
  api.claim = vi.fn(async () => { throw new Refused() })
  await expect(workOnce(api, host, controller.signal)).rejects.toThrow(Unavailable)
  api.sync = async () => ({ epoch: 2, paused: true, items: [
    { kind: 'agent', id: command.agent_id, revision: 2, case_id: randomUUID(), action: 'assign' },
  ] })
  await expect(workOnce(api, host, controller.signal)).resolves.toBe('idle')
  expect(api.ack).toHaveBeenCalledOnce()
  expect(api.claim).toHaveBeenCalledOnce()
  expect(api.infer).not.toHaveBeenCalled()
})

it('loses a delayed claim during suspension before beginning work', async () => {
  vi.useFakeTimers()
  const { api, open, command } = fixture()
  const host = await open()
  api.claim = async () => {
    vi.setSystemTime(new Date(Date.now() + 60_000))
    return { epoch: 1, command }
  }
  await expect(workOnce(api, host, controller.signal)).rejects.toThrow(Unavailable)
  expect(api.infer).not.toHaveBeenCalled()
  expect(api.complete).not.toHaveBeenCalled()
})

it.each(['revoked', 'offline', 'hung'])('aborts a live turn if renewal is %s', async reason => {
  vi.useFakeTimers()
  const { api, open } = fixture()
  const host = await open()
  const inference = vi.fn()
  api.infer = async (_record, _command, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { inference(); reject(signal.reason) })
  })
  api.renew = async () => {
    if (reason === 'hung') return new Promise(() => {})
    throw reason === 'offline' ? new Unavailable() : new Refused()
  }
  const failure = expect(workOnce(api, host, controller.signal)).rejects.toThrow(Unavailable)
  await vi.advanceTimersByTimeAsync(31_000)
  await failure
  expect(inference).toHaveBeenCalledOnce()
  expect(api.complete).not.toHaveBeenCalled()
})

it('recovers a lost completion on a fresh claim without rerunning a turn, but separates agents and epochs', async () => {
  const { api, open, command, state } = fixture()
  const host = await open()
  vi.mocked(api.complete).mockRejectedValueOnce(new Unavailable())
  await expect(workOnce(api, host, controller.signal)).rejects.toThrow(Unavailable)
  command.claim_id = randomUUID()
  await expect(workOnce(api, await state.open(), controller.signal)).resolves.toBe('done')
  expect(api.infer).toHaveBeenCalledOnce()
  command.agent_id = randomUUID()
  await expect(workOnce(api, host, controller.signal)).resolves.toBe('done')
  expect(api.infer).toHaveBeenCalledTimes(2)
  api.claim = async () => ({ epoch: 2, command })
  await expect(workOnce(api, host, controller.signal)).rejects.toThrow(Unavailable)
  expect(api.infer).toHaveBeenCalledTimes(2)
  expect(api.complete).toHaveBeenCalledTimes(3)
})
