import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { WebSocketServer } from 'ws'
import { TEST_CERT, TEST_KEY } from '../../support/testTlsIdentity'

const root = path.resolve(__dirname, '../../..')
const cleanup: (() => void)[] = []
afterEach(() => { for (const undo of cleanup.splice(0)) undo() })

/** `seconds` of 24 kHz mono PCM16: silence, or a tone loud enough to be speech to the client's cutter. */
function wav(seconds: number, tone = false) {
  const samples = Math.round(24000 * seconds)
  const out = Buffer.alloc(44 + samples * 2)
  out.write('RIFF', 0); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(24000, 24)
  out.writeUInt32LE(48000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34)
  out.write('data', 36); out.writeUInt32LE(samples * 2, 40)
  if (tone) for (let i = 0; i < samples; i++) out.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / 24000)), 44 + i * 2)
  return out
}

const body = (request: IncomingMessage) => new Promise<Record<string, unknown>>(resolve => {
  let text = ''
  request.on('data', chunk => { text += chunk }).on('end', () => resolve(text ? JSON.parse(text) : {}))
})

/**
 * The script against a local service: the access endpoint refuses, or issues a ticket for a realtime service (wss, the
 * test identity) that answers session.update with session.updated (`ready`) or never does. Returns what it said.
 */
async function acceptance(service: { refuse: true } | { ready: boolean }, clip: Buffer) {
  const model = 'gpt-4o-transcribe'
  const realtime = createTlsServer({ cert: TEST_CERT, key: TEST_KEY })
  await new Promise<void>(resolve => realtime.listen(0, '127.0.0.1', resolve))
  const sockets = new WebSocketServer({ server: realtime, handleProtocols: protocols => protocols.has('realtime') ? 'realtime' : false })
  cleanup.push(() => { for (const socket of sockets.clients) socket.terminate(); sockets.close(); realtime.close() })
  const events: string[] = []
  sockets.on('connection', socket => socket.on('message', data => {
    const event = JSON.parse(data.toString()) as { type: string }
    events.push(event.type)
    if (event.type === 'session.update' && 'ready' in service && service.ready) socket.send(JSON.stringify({ type: 'session.updated' }))
    if (event.type === 'input_audio_buffer.commit') {
      socket.send(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-1' }))
      socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-1', content_index: 0, transcript: '语音输入。' }))
    }
  }))
  const realtimePort = (realtime.address() as AddressInfo).port
  const paths: string[] = []
  const server = createServer(async (request, response) => {
    paths.push(request.url!)
    const answer = (status: number, value: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
    if (request.url === '/rest/v1/rpc/capabilities') return answer(200, { release: 'test', capabilities: ['platform_models'] })
    if ('refuse' in service) return answer(403, { reason: 'membership_required' })
    const asked = await body(request)
    if (asked.purpose !== 'voice_transcription') return answer(403, { reason: 'model_unavailable' })
    if (asked.action === 'voice_models') return answer(200, { models: [{ id: model, name: 'Transcribe' }], default: model })
    if (asked.action !== 'issue') return answer(200, {})
    const now = Date.now()
    return answer(200, { session_id: asked.session_id, token: 'fixture', model_id: model, ws_url: `wss://127.0.0.1:${realtimePort}/v1/realtime?model=${model}`,
      renew_at: new Date(now + 60_000).toISOString(), expires_at: new Date(now + 120_000).toISOString() })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-acceptance-'))
  cleanup.push(() => server.close(), () => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'fixtures'))
  fs.writeFileSync(path.join(dir, 'fixtures/clip.wav'), clip)
  fs.writeFileSync(path.join(dir, 'ca.pem'), TEST_CERT)
  fs.writeFileSync(path.join(dir, 'cases.json'), JSON.stringify({ cases: [{ name: 'clip', file: 'clip.wav', language: 'follow', locale: 'zh-CN' }] }))
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ access_token: 'fixture', user: { id: 'fixture' } }))
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/voice-acceptance/run.ts', '--session', path.join(dir, 'session.json'), '--private', dir, '--only', 'clip'], {
    cwd: root, env: { ...process.env, GUGU_SUPABASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GUGU_SUPABASE_ANON_KEY: 'fixture',
      NODE_EXTRA_CA_CERTS: path.join(dir, 'ca.pem') },
  })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const code = await new Promise(resolve => child.on('close', resolve))
  return { paths, events, output, code }
}

test('a refused connection fails even a silent clip', async () => {
  const { paths, output, code } = await acceptance({ refuse: true }, wav(0.1))
  expect(paths, output).toContain('/functions/v1/model-access')
  expect(output).toContain('connection: refused (membership_required) → finished')
  expect(output).toContain('client failure connect:membership_required')
  expect(code).toBe(1)
}, 60_000)

test('a connection the service never readies (no session.updated) fails, and says so', async () => {
  const { events, output, code } = await acceptance({ ready: false }, wav(0.1))
  expect(events, output).toContain('session.update')
  expect(output).toContain('connection: not ready → finished')
  expect(output).toContain('client failure connect:no session.updated within 20 s')
  expect(code).toBe(1)
}, 60_000)

test('a ready connection fed no frames passes with no text', async () => {
  const { events, output, code } = await acceptance({ ready: true }, wav(0))
  expect(events, output).toContain('session.update')
  expect(output).toContain('connection: ready (session.updated) → fed 0 frame(s) → finished')
  expect(output).toContain('PASS clip')
  expect(output).toContain('text: ""')
  expect(code).toBe(0)
}, 60_000)

test('a ready connection fed speech passes with the service\'s words', async () => {
  const { events, output, code } = await acceptance({ ready: true }, wav(1, true))
  expect(events, output).toContain('input_audio_buffer.append')
  expect(output).toContain('connection: ready (session.updated) → fed 10 frame(s) → finished')
  expect(output).toContain('PASS clip')
  expect(output).toContain('text: "语音输入。"')
  expect(code).toBe(0)
}, 60_000)
