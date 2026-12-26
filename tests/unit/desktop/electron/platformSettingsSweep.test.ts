import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sweepStalePlatformSettingsFiles } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model'

// The window and every account process share one temporary directory, and each has its own relay ledger.
let temp: string
let profile: string
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'relay-sweep-'))
  profile = join(temp, 'profile')
  for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, temp)
  await mkdir(join(profile, 'accounts', 'a'), { recursive: true })
  await mkdir(join(profile, 'accounts', 'b'), { recursive: true })
  // Every writer is gone, as after a restart.
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('exited'), { code: 'ESRCH' }) })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(temp, { recursive: true, force: true })
})

const tag = (root: string) => `i${createHash('sha256').update(root).digest('hex').slice(0, 8)}`
async function files(...names: string[]) {
  for (const name of names) await writeFile(join(temp, name), '{}')
}
async function left() {
  return (await readdir(temp)).filter(name => name.startsWith('gugu-platform-')).sort()
}

it.each([
  ['the window', () => profile],
  ['another account', () => join(profile, 'accounts', 'b')],
  ['the account itself', () => join(profile, 'accounts', 'a')],
])('the sweep of %s keeps what an account ledger names and removes what none names', async (_name, dataDir) => {
  const named = ['gugu-platform-credential-7-aaaa1111.curlrc', 'gugu-platform-credential-7-aaaa1111.sh', 'gugu-platform-settings-7-bbbb2222.json']
  await files(...named, 'gugu-platform-settings-7-cccc3333.json', 'gugu-platform-credential-7-dddd4444.sh')
  await writeFile(join(profile, 'accounts', 'a', 'platform-relay-sessions.json'), JSON.stringify({ records: [{
    key: 'session', credentialConfigPath: join(temp, named[0]!), helperPath: join(temp, named[1]!), settingsPath: join(temp, named[2]!),
  }] }))
  await sweepStalePlatformSettingsFiles(undefined, dataDir())
  expect(await left()).toEqual(named)
})

it('leaves another installation\'s files to it, and removes its own unnamed ones', async () => {
  const other = `gugu-platform-settings-7-${tag(join(temp, 'stable'))}-eeee5555.json`
  await files(other, `gugu-platform-settings-7-${tag(profile)}-ffff6666.json`, `gugu-platform-credential-7-${tag(profile)}-abcd7777.sh`)
  await sweepStalePlatformSettingsFiles(undefined, join(profile, 'accounts', 'a'))
  expect(await left()).toEqual([other])
})
