import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMacHelperClient } from '../../../../apps/desktop/electron/device-actions/native/mac-helper-client'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'

installHostLocaleStore(new HostLocaleStore(() => ['en-US']))

// A keychain secret travels back over the helper's stdout. Nothing the client logs may carry it: not the reply, not a stray
// non-JSON line, not stderr noise around it.
const SECRET = 'sentinel-Safe-Storage-7f3a9c'

const FAKE_HELPER = `#!/usr/bin/env node
const readline = require('node:readline')
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line)
  process.stderr.write('fake helper: answering ' + method + '\\n')
  process.stdout.write('stray ${SECRET}\\n')
  process.stdout.write(JSON.stringify({ id, ok: true, result: { password: '${SECRET}' } }) + '\\n')
})
`

describe('mac helper client and secrets', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

  it('returns the secret to the caller and logs none of it', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mac-helper-secret-'))
    const binary = path.join(dir, 'gugu-mac-helper')
    writeFileSync(binary, FAKE_HELPER)
    chmodSync(binary, 0o755)
    const logged: unknown[] = []
    const log = { info: (fields: Record<string, unknown>, msg: string) => logged.push(fields, msg), warn: (fields: Record<string, unknown>, msg: string) => logged.push(fields, msg) }
    const client = createMacHelperClient({ binary, missingMessage: () => 'missing', log })
    try {
      const result = await client.call<{ password: string }>('keychain.genericPassword', { service: 'Chrome Safe Storage', account: 'Chrome' })
      expect(result.password).toBe(SECRET)
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(logged.length).toBeGreaterThan(0)
      expect(JSON.stringify(logged)).not.toContain(SECRET)
    } finally {
      client.dispose()
    }
  })
})
