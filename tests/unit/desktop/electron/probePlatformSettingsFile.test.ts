import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { buildProbePlatformCredentials } from '../../../../apps/desktop/electron/harness-catalog-probe-env'

it.skipIf(process.platform === 'win32')('replaces an existing probe settings file with a private document in the scratch directory', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gugu-catalog-probe-settings-'))
  try {
    const file = join(scratch, 'probe-settings.json')
    await writeFile(file, '{}')
    await chmod(file, 0o644)

    const credentials = await buildProbePlatformCredentials('claude', scratch)
    expect(credentials.sessionMeta).toMatchObject({ claudeCode: { options: { settings: file } } })
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(Object.keys(JSON.parse(await readFile(file, 'utf8')))).toContain('env')
  } finally { await rm(scratch, { recursive: true, force: true }) }
})
