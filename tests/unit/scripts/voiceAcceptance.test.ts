import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

const root = path.resolve(__dirname, '../../..')
const cleanup: (() => void)[] = []
afterEach(() => { for (const undo of cleanup.splice(0)) undo() })

/** 0.1 s of silence, 24 kHz mono PCM16. */
function silence() {
  const wav = Buffer.alloc(44 + 4800)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24)
  wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(4800, 40)
  return wav
}

test('the voice acceptance script reaches the service, and a refused connection fails even a silent clip', async () => {
  const paths: string[] = []
  const server = createServer((request, response) => {
    paths.push(request.url!)
    const capabilities = request.url === '/rest/v1/rpc/capabilities'
    response.writeHead(capabilities ? 200 : 403, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(capabilities ? { release: 'test', capabilities: ['platform_models'] } : { reason: 'membership_required' }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-acceptance-'))
  cleanup.push(() => server.close(), () => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'fixtures'))
  fs.writeFileSync(path.join(dir, 'fixtures/clip.wav'), silence())
  fs.writeFileSync(path.join(dir, 'cases.json'), JSON.stringify({ cases: [{ name: 'clip', file: 'clip.wav', language: 'follow', locale: 'zh-CN' }] }))
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ access_token: 'fixture', user: { id: 'fixture' } }))
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/voice-acceptance/run.ts', '--session', path.join(dir, 'session.json'), '--private', dir, '--only', 'clip'], {
    cwd: root, env: { ...process.env, GUGU_SUPABASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GUGU_SUPABASE_ANON_KEY: 'fixture' },
  })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const code = await new Promise(resolve => child.on('close', resolve))
  expect(paths, output).toContain('/functions/v1/model-access')
  expect(output).toContain('client failure connect:membership_required')
  expect(code).toBe(1)
}, 60_000)
