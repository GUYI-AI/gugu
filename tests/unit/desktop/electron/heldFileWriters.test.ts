import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVICE_STORE, type FileRevision } from '@gugu/core/shared/fileResolver'

let home: string
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'gugu-held-writers-')) })
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

/** The records module as one process has it: its own write queue. */
async function aProcess() {
  vi.resetModules()
  return import('../../../../apps/desktop/electron/heldFileRecords')
}
function revision(name: string): FileRevision {
  const sha256 = createHash('sha256').update(name).digest('hex')
  return { source: 'local', item_id: name, chat_id: 'group', file_name: name, content_type: 'text/plain', size_bytes: name.length,
    sha256, host_account_id: 'owner', host_device_id: 'device', host_project_id: DEVICE_STORE,
    relative_path: `.gugu/attachments/${sha256}/${name}`, workspace: { path: name } as FileRevision['workspace'] }
}

describe('the window and the account\'s process keep records in one account home', () => {
  it('neither drops a record the other wrote at the same time, and each finds both', async () => {
    const account = await aProcess(), window = await aProcess()
    const accountEnv = { GUGU_HOME: home }, windowEnv = window.windowHeldFiles(accountEnv)
    const names: string[] = []
    for (let round = 0; round < 20; round++) {
      const sent = `sent-${round}.txt`, looked = `looked-${round}.txt`
      names.push(sent, looked)
      await Promise.all([
        window.rememberProjectFile(revision(sent), 'owner', windowEnv),
        account.rememberProjectFile(revision(looked), 'owner', accountEnv),
      ])
    }
    for (const [records, env] of [[account, accountEnv], [window, windowEnv]] as const) {
      const missing = []
      for (const name of names) if (!await records.findProjectFileByName('group', name, 'owner', 'device', env)) missing.push(name)
      expect(missing).toEqual([])
    }
  })
})
