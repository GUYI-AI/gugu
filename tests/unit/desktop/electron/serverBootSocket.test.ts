import fs from 'node:fs'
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
  if (${outcome === 'failed'}) { await server.close(); process.exit(7) }
  process.on('SIGTERM', () => server.close())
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
