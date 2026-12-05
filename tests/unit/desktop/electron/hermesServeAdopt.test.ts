import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ADOPTED_FILE, adoptEarlierSession } from '../../../../apps/desktop/electron/runtime/hermes-serve/adopt'

/**
 * A Hermes session from before Gugu's own HERMES_HOME is moved over once, through Hermes' public entry points: the
 * CLI export against the person's home, then the dashboard import on Gugu's serve (shapes measured on v2026.9.24).
 */
const FAKE_HERMES = `#!${process.execPath}
const fs = require('node:fs');
const [, , sessions, action, out, flag, id] = process.argv;
fs.appendFileSync(process.env.CALLS, JSON.stringify({ action: sessions + ' ' + action, id, home: process.env.HERMES_HOME }) + '\\n');
if (id === 'missing') { process.stdout.write('Session not found\\n'); process.exit(1); }
fs.writeFileSync(out, JSON.stringify({ id, messages: [{ role: 'user', content: 'seed' }] }) + '\\n');
`

let dir: string
let server: Server
let imports: unknown[]
let status: number
let serve: { port: number; token: string }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gugu-hermes-adopt-'))
  await mkdir(join(dir, 'agent-homes', 'hermes', '.hermes'), { recursive: true })
  await writeFile(join(dir, 'agent-homes', 'hermes', '.gugu-agent-home.json'), JSON.stringify({ sourceRoot: join(dir, 'person') }))
  await writeFile(join(dir, 'hermes'), FAKE_HERMES)
  await chmod(join(dir, 'hermes'), 0o755)
  process.env.CALLS = join(dir, 'calls.jsonl')
  imports = []
  status = 200
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      imports.push({ url: request.url, token: request.headers['x-hermes-session-token'], body: JSON.parse(body) })
      response.writeHead(status).end(JSON.stringify({ ok: status === 200 }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  serve = { port: (server.address() as { port: number }).port, token: 'serve-token' }
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

const guguHome = () => join(dir, 'agent-homes', 'hermes', '.hermes')
const calls = async () => (await readFile(join(dir, 'calls.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line))

it('exports the one session from the person\'s home, imports it into Gugu\'s serve, and records it', async () => {
  expect(await adoptEarlierSession({ sessionId: 's-1', guguHome: guguHome(), bin: join(dir, 'hermes'), serve })).toBe(true)
  expect(await calls()).toEqual([{ action: 'sessions export', id: 's-1', home: join(dir, 'person') }])
  expect(imports).toEqual([{ url: '/api/sessions/import', token: 'serve-token', body: { sessions: [{ id: 's-1', messages: [{ role: 'user', content: 'seed' }] }] } }])
  expect(JSON.parse(await readFile(join(guguHome(), ADOPTED_FILE), 'utf8'))).toEqual(['s-1'])
  // Moved once: a second refusal for the same id is Hermes' own answer again.
  expect(await adoptEarlierSession({ sessionId: 's-1', guguHome: guguHome(), bin: join(dir, 'hermes'), serve })).toBe(false)
  expect(await calls()).toHaveLength(1)
})

it('fails loudly when the move fails, and records nothing so it can be retried', async () => {
  await expect(adoptEarlierSession({ sessionId: 'missing', guguHome: guguHome(), bin: join(dir, 'hermes'), serve }))
    .rejects.toThrow(/Could not read this conversation from your own Hermes .*Session not found/)
  status = 400
  await expect(adoptEarlierSession({ sessionId: 's-2', guguHome: guguHome(), bin: join(dir, 'hermes'), serve }))
    .rejects.toThrow(/Could not move this conversation into Gugu's Hermes \(HTTP 400/)
  await expect(readFile(join(guguHome(), ADOPTED_FILE))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('has nothing to move when Gugu never imported from a person\'s Hermes home', async () => {
  await rm(join(dir, 'agent-homes', 'hermes', '.gugu-agent-home.json'))
  expect(await adoptEarlierSession({ sessionId: 's-1', guguHome: guguHome(), bin: join(dir, 'hermes'), serve })).toBe(false)
  expect(await calls()).toEqual([])
})
