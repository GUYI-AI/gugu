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
 * How the realtime service answers each connection's session.update (1 = the first): readies it after `after` ms, or
 * never; with `closeAfter`, closes it that long after readying it; with `closeOnCommit`, closes it on the client's commit
 * (its finish) instead of answering.
 */
type Readies = (connection: number) => { after: number; closeAfter?: number; closeOnCommit?: true } | null

/**
 * The script against a local service: the access endpoint refuses, or issues a ticket for a realtime service (wss, the
 * test identity) that readies connections as `readies` says. With `files`, it also issues one for file uploads to the
 * same host, and answers each `files` ms after it arrived with `文件定稿。`; without, it refuses uploads, so a case's
 * words are the live ones. Returns what it said, and what each connection received.
 */
async function acceptance(service: { refuse: true } | { readies: Readies; files?: number }, clip: Buffer) {
  const model = 'gpt-4o-transcribe'
  const realtime = createTlsServer({ cert: TEST_CERT, key: TEST_KEY }, (request, response) => {
    request.resume().on('end', () => setTimeout(() => {
      response.writeHead(request.url === '/v1/audio/transcriptions' ? 200 : 404, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ text: '文件定稿。' }))
    }, 'files' in service ? service.files : 0))
  })
  await new Promise<void>(resolve => realtime.listen(0, '127.0.0.1', resolve))
  const sockets = new WebSocketServer({ server: realtime, handleProtocols: protocols => protocols.has('realtime') ? 'realtime' : false })
  const timers: ReturnType<typeof setTimeout>[] = []
  cleanup.push(() => { timers.forEach(clearTimeout); for (const socket of sockets.clients) socket.terminate(); sockets.close(); realtime.close() })
  const events: string[][] = []
  sockets.on('connection', socket => {
    const received: string[] = []
    const connection = events.push(received)
    socket.on('message', data => {
      const event = JSON.parse(data.toString()) as { type: string }
      received.push(event.type)
      const ready = event.type === 'session.update' && 'readies' in service ? service.readies(connection) : null
      if (ready) timers.push(setTimeout(() => {
        socket.send(JSON.stringify({ type: 'session.updated' }))
        if (ready.closeAfter !== undefined) timers.push(setTimeout(() => socket.close(), ready.closeAfter))
      }, ready.after))
      if (event.type === 'input_audio_buffer.commit') {
        if ('readies' in service && service.readies(connection)?.closeOnCommit) return socket.close()
        socket.send(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item-1' }))
        socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item-1', content_index: 0, transcript: '语音输入。' }))
      }
    })
  })
  const realtimePort = (realtime.address() as AddressInfo).port
  const paths: string[] = []
  const server = createServer(async (request, response) => {
    paths.push(request.url!)
    const answer = (status: number, value: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
    if (request.url === '/rest/v1/rpc/capabilities') return answer(200, { release: 'test', capabilities: ['platform_models'] })
    if ('refuse' in service) return answer(403, { reason: 'membership_required' })
    const asked = await body(request)
    const now = Date.now()
    const times = { renew_at: new Date(now + 60_000).toISOString(), expires_at: new Date(now + 120_000).toISOString() }
    if (asked.purpose === 'account_tools' && asked.action === 'issue' && 'files' in service) return answer(200, { session_id: asked.session_id, token: 'fixture',
      relay_url: `https://127.0.0.1:${realtimePort}`, callable_routes: { '/v1/audio/transcriptions': ['gpt-transcribe'] }, ...times })
    if (asked.purpose !== 'voice_transcription') return answer(403, { reason: 'model_unavailable' })
    if (asked.action === 'voice_models') return answer(200, { models: [{ id: model, name: 'Transcribe' }], default: model })
    if (asked.action !== 'issue') return answer(200, {})
    return answer(200, { session_id: asked.session_id, token: 'fixture', model_id: model, ws_url: `wss://127.0.0.1:${realtimePort}/v1/realtime?model=${model}`, ...times })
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

const silence = fs.readFileSync(path.join(root, 'scripts/voice-acceptance/fixtures/silence.wav'))
const appends = (events: string[]) => events.filter(type => type === 'input_audio_buffer.append').length

test('a refused connection fails even a silent clip', async () => {
  const { paths, output, code } = await acceptance({ refuse: true }, silence)
  expect(paths, output).toContain('/functions/v1/model-access')
  expect(output).toContain('connection: refused (membership_required) → finished')
  expect(output).toContain('client failure connect:membership_required')
  expect(code).toBe(1)
}, 60_000)

test('connections the service never readies (no session.updated) fail, and say so', async () => {
  const { events, output, code } = await acceptance({ readies: () => null }, silence)
  expect(events[0], output).toContain('session.update')
  // The client gave the first up at 15 s and opened a second, also never readied, before the run's 20 s.
  expect(output).toContain('connection: not ready (2 connection(s) opened) → finished on connection 2')
  expect(output).toContain('client failure connect:no session.updated within 20 s')
  expect(events.flat()).not.toContain('input_audio_buffer.append')
  expect(code).toBe(1)
}, 60_000)

test('a ready connection fed a silent 3 s clip passes with no text: 30 frames fed, whatever went up', async () => {
  const { events, output, code } = await acceptance({ readies: () => ({ after: 0 }) }, silence)
  expect(output, output).toMatch(/connection: ready on connection 1 \(session\.updated\) → fed 30 frame\(s\) \(sent up: \d+ on connection 1\) → finished on connection 1/)
  expect(events).toHaveLength(1)
  expect(output).toContain('PASS clip')
  expect(output).toContain('text: ""')
  expect(code).toBe(0)
}, 60_000)

test('an empty clip on a ready connection is fed no frames, and says so', async () => {
  const { output, code } = await acceptance({ readies: () => ({ after: 0 }) }, wav(0))
  expect(output).toContain('connection: ready on connection 1 (session.updated) → fed 0 frame(s) (sent up: 0 on connection 1) → finished on connection 1')
  expect(code).toBe(0)
}, 60_000)

test('a ready connection fed speech passes with the service\'s words', async () => {
  const { events, output, code } = await acceptance({ readies: () => ({ after: 0 }) }, wav(1, true))
  expect(output, output).toMatch(/connection: ready on connection 1 \(session\.updated\) → fed 10 frame\(s\) \(sent up: [1-9]\d* on connection 1\) → finished on connection 1/)
  expect(appends(events[0]!)).toBeGreaterThan(0)
  expect(output).toContain('PASS clip')
  expect(output).toContain('text: "语音输入。"')
  expect(code).toBe(0)
}, 60_000)

test('when the first connection is never readied, the run is the second\'s: ready, fed and finished there', async () => {
  const { events, output, code } = await acceptance({ readies: connection => connection === 2 ? { after: 0 } : null }, wav(1, true))
  expect(output, output).toMatch(/connection: ready on connection 2 \(session\.updated\) → fed 10 frame\(s\) \(sent up: 0 on connection 1, [1-9]\d* on connection 2\) → finished on connection 2/)
  expect(events).toHaveLength(2)
  expect(appends(events[0]!)).toBe(0)
  expect(appends(events[1]!)).toBeGreaterThan(0)
  expect(events[1]).toContain('input_audio_buffer.commit')
  expect(output).toContain('PASS clip')
  expect(code).toBe(0)
}, 60_000)

test('the first connection\'s session.updated, sent after the client gave it up, is not the second\'s readiness', async () => {
  // The first is answered 15.05 s after it asked, just past the client's 15 s; the second 2 s after it asks.
  const { events, output, code } = await acceptance({ readies: connection => ({ after: connection === 1 ? 15_050 : 2000 }) }, wav(1, true))
  expect(output, output).toMatch(/connection: ready on connection 2 \(session\.updated\) → fed 10 frame\(s\) \(sent up: 0 on connection 1, [1-9]\d* on connection 2\) → finished on connection 2/)
  expect(events).toHaveLength(2)
  expect(appends(events[0]!)).toBe(0)
  expect(code).toBe(0)
}, 60_000)

test('a connection the service closes after it was ready fails the case, though the client is on a new ready one', async () => {
  // Connection 1 is readied, then closed 500 ms into a 3 s clip; the client opens connection 2, which is readied too.
  const { events, output, code } = await acceptance({ readies: connection => ({ after: 0, ...(connection === 1 && { closeAfter: 500 }) }) }, wav(3, true))
  expect(output, output).toMatch(/connection: ready on connection 1 \(session\.updated\) → fed ([1-9]|[12]\d) frame\(s\) \(sent up: \d+ on connection 1(, \d+ on connection 2)?\) → finished on connection [12]/)
  expect(output).toMatch(/client failure connect:reconnected after ready \(ready on connection 1, (it closed|connection 2 opened)\)/)
  expect(output).toContain('FAIL clip')
  expect(events.length).toBeGreaterThanOrEqual(1)
  expect(code).toBe(1)
}, 60_000)

test('a ready connection the service closes during the finish, before its last words, fails the case', async () => {
  const { events, output, code } = await acceptance({ readies: () => ({ after: 0, closeOnCommit: true }), files: 1000 }, wav(1, true))
  expect(events[0], output).toContain('input_audio_buffer.commit')
  expect(output).toMatch(/connection: ready on connection 1 \(session\.updated\) → fed 10 frame\(s\) \(sent up: [1-9]\d* on connection 1\) → finished on connection 1/)
  // The client finished from the file without a word about the lost connection: only the script says it.
  expect(output).toContain('text: "文件定稿。"')
  expect(output).toContain('client failure connect:closed during finish (connection 1)')
  expect(output).not.toContain('client failure incomplete')
  expect(output).toContain('FAIL clip')
  expect(code).toBe(1)
}, 60_000)
