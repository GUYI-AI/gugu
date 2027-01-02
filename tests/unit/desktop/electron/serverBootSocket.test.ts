import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { checkAccountBoot } from '../../../../apps/desktop/electron/server/server-selftest'

const resolve = createRequire(import.meta.url).resolve

it.skipIf(process.platform === 'win32').each(['ready', 'failed'])('removes the cold boot socket directory with a long TMPDIR (%s)', async outcome => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-socket-'))
  const binary = path.join(tmp, 'gugu-server')
  const record = path.join(tmp, 'observed.json')
  try {
    const long = path.join(tmp, 'a'.repeat(110))
    fs.mkdirSync(long)
    vi.stubEnv('TMPDIR', long)
    // Run the actual attach listener in the account child. Only the rest of account boot is synthetic.
    fs.writeFileSync(binary, `#!/usr/bin/env node
require(${JSON.stringify(resolve('tsx/cjs'))})
const { startPtyAttachServer } = require(${JSON.stringify(resolve('../../../../apps/desktop/electron/session/main/core/pty/attach/attach-server.ts'))})
const fs = require('node:fs')
const { GUGU_USER_DATA_DIR: data, GUGU_SERVER_HOME: home } = process.env
startPtyAttachServer(data, { warn() {} }).then(async server => {
  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ data, home, socket: server.socketPath }))
  if (${outcome === 'failed'}) process.exit(7)
  process.on('SIGTERM', () => process.exit(0))
  const at = Date.now()
  fs.writeFileSync(data + '/activity.json', JSON.stringify({ at, startedAt: at, pid: process.pid }))
})
`, { mode: 0o700 })
    if (outcome === 'failed') await expect(checkAccountBoot(binary)).rejects.toThrow('exited before serving (7)')
    else await checkAccountBoot(binary)
    const { data, home, socket } = JSON.parse(fs.readFileSync(record, 'utf8'))
    expect(fs.existsSync(home)).toBe(false)
    expect(fs.existsSync(path.dirname(socket)), socket).toBe(false)
    expect(socket).toBe(path.join(data, 'run', 'pty-attach.sock'))
  } finally {
    vi.unstubAllEnvs()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')('boots the trial account on the server the installation recorded, not the built one', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-backend-'))
  const requests = { own: 0, built: 0 }
  const listen = async (name: keyof typeof requests) => {
    const server = http.createServer((_request, response) => { requests[name]++; response.end() })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` }
  }
  const own = await listen('own'), built = await listen('built')
  try {
    const record = { schema: 1, backendUrl: own.url, channel: 'beta', updateOwner: 'server', server: { url: own.url, anonKey: 'fixture' } }
    fs.writeFileSync(path.join(tmp, 'installation.json'), JSON.stringify(record))
    vi.stubEnv('GUGU_SERVER_HOME', tmp)
    // The account's choice of backend (server-entry applyInstalledServer, tested there) over the record it finds.
    const binary = path.join(tmp, 'gugu-server')
    fs.writeFileSync(binary, `#!/usr/bin/env node
const fs = require('node:fs')
const { GUGU_USER_DATA_DIR: data, GUGU_SERVER_HOME: home } = process.env
let url = ${JSON.stringify(built.url)}
try { url = JSON.parse(fs.readFileSync(home + '/installation.json', 'utf8')).server.url } catch {}
fetch(url).then(() => {
  process.on('SIGTERM', () => process.exit(0))
  const at = Date.now()
  fs.writeFileSync(data + '/activity.json', JSON.stringify({ at, startedAt: at, pid: process.pid }))
  setInterval(() => {}, 1000)
})
`, { mode: 0o700 })
    await checkAccountBoot(binary)
    expect(requests).toEqual({ own: 1, built: 0 })
  } finally {
    vi.unstubAllEnvs()
    own.server.closeAllConnections(); built.server.closeAllConnections()
    own.server.close(); built.server.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
