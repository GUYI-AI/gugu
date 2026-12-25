import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMacHelperClient } from '../../../../apps/desktop/electron/device-actions/native/mac-helper-client'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'

installHostLocaleStore(new HostLocaleStore(() => ['en-US']))

// A keychain read can wait minutes at macOS's dialogs. The helper answers each request on its own, so other calls go on
// meanwhile; a read the person cancelled may still answer later, and that reply is dropped, never logged (it holds a secret).
const SECRET = 'sentinel-Safe-Storage-late-41d9'

const FAKE_HELPER = `#!/usr/bin/env node
const readline = require('node:readline')
const held = []
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line)
  if (method === 'keychain.genericPassword') { held.push(id); return }
  if (method === 'test.release') {
    for (const keychainId of held.splice(0)) process.stdout.write(JSON.stringify({ id: keychainId, ok: true, result: { password: '${SECRET}' } }) + '\\n')
  }
  process.stdout.write(JSON.stringify({ id, ok: true, result: { method } }) + '\\n')
})
`

describe('mac helper client while a keychain read waits', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

  function client(script = FAKE_HELPER) {
    dir = mkdtempSync(path.join(tmpdir(), 'mac-helper-hang-'))
    const binary = path.join(dir, 'gugu-mac-helper')
    writeFileSync(binary, script)
    chmodSync(binary, 0o755)
    const logged: unknown[] = []
    const log = { info: (fields: Record<string, unknown>, msg: string) => logged.push(fields, msg), warn: (fields: Record<string, unknown>, msg: string) => logged.push(fields, msg) }
    return { helper: createMacHelperClient({ binary, missingMessage: () => 'missing', log }), logged }
  }

  // The helper starts on its first call: over 2 s on a busy CI Mac. Started here, so no time or limit below includes it.
  async function started() {
    const made = client()
    try {
      await made.helper.call('system.ping', {}, { timeoutMs: 30_000 })
    } catch (error) {
      made.helper.dispose()
      throw error
    }
    return made
  }

  // Cold start: no ping first. A helper that never answers its first request is still judged by the call's own limit.
  it('times out the first call of a helper that never answers', async () => {
    const { helper } = client('#!/usr/bin/env node\nprocess.stdin.resume()\n')
    try {
      const sent = Date.now()
      await expect(helper.call('system.ping', {}, { timeoutMs: 3_000 })).rejects.toMatchObject({ name: 'NativeCallError', code: 'timeout' })
      expect(Date.now() - sent).toBeGreaterThanOrEqual(2_900)
    } finally {
      helper.dispose()
    }
  })

  it('refuses at once, without starting anything, when the helper is missing', async () => {
    const helper = createMacHelperClient({ binary: path.join(tmpdir(), 'no-such-dir-mac-helper', 'gugu-mac-helper'), missingMessage: () => 'missing' })
    expect(helper.available()).toMatchObject({ ok: false })
    await expect(helper.call('system.ping', {}, { timeoutMs: 600_000 })).rejects.toMatchObject({ name: 'NativeCallError', code: 'unsupported' })
    helper.dispose()
  })

  it('answers another call at once while a keychain read hangs', async () => {
    const { helper } = await started()
    try {
      const keychain = helper.call('keychain.genericPassword', { service: 'Chrome Safe Storage', account: 'Chrome' }, { timeoutMs: 600_000 })
      keychain.catch(() => {})
      const started = Date.now()
      await expect(helper.call('system.ping', {}, { timeoutMs: 5_000 })).resolves.toEqual({ method: 'system.ping' })
      expect(Date.now() - started).toBeLessThan(2_000)
    } finally {
      helper.dispose()
    }
  })

  it('after Cancel, drops the late reply and logs none of it', async () => {
    const { helper, logged } = await started()
    try {
      const cancel = new AbortController()
      const keychain = helper.call('keychain.genericPassword', { service: 'Chrome Safe Storage', account: 'Chrome' }, { signal: cancel.signal, timeoutMs: 600_000 })
      const settled = keychain.then(value => ({ value }), (error: Error) => ({ error: error.message }))
      cancel.abort()
      expect(await settled).toEqual({ error: 'Cancelled' })
      // The helper now answers the cancelled read (its secret) and then this call: the client stays usable.
      await expect(helper.call('test.release', {}, { timeoutMs: 5_000 })).resolves.toEqual({ method: 'test.release' })
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(JSON.stringify(logged)).not.toContain(SECRET)
    } finally {
      helper.dispose()
    }
  })
})
