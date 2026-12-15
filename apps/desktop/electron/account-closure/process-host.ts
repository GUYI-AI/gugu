import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWriteText } from '@gugu/core/local/state/paths'
import { accountDirectory, accountKeyFile, type Seal } from '../account-process/account-processes'
import type { createAccountProcessHost } from '../account-process/account-process-host'
import { removeStoredFile, signOutRecordBeside } from '../foundation/server/stored-path'
import { removeClosureOwnerDirectory } from './owner-directory'
import { ClosureFailure, type DesktopClosureReceiptPorts } from './receipts'
import { createClosureHost } from './v2-service'

type Processes = Pick<ReturnType<typeof createAccountProcessHost>, 'hold' | 'markDeleted'>

/** The identity barrier serializes all replacements. Recovery must outlive the account directory and its key. */
function windowClosureSecrets(userData: string, seal: Seal): DesktopClosureReceiptPorts['secrets'] {
  const file = join(userData, 'account-closure.enc')
  async function read(): Promise<Record<string, string>> {
    let text: string
    try { text = await readFile(file, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
    if (!seal.available()) throw new ClosureFailure('closure_storage_unavailable')
    const entries = JSON.parse(seal.decrypt(Buffer.from(text, 'base64'))) as Record<string, string>
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)
      || Object.values(entries).some(value => typeof value !== 'string')) throw new ClosureFailure('closure_storage_unavailable')
    return entries
  }
  return {
    async getSecret(key) { return (await read())[key] ?? null },
    async setSecret(key, value) {
      if (!seal.available()) throw new ClosureFailure('closure_storage_unavailable')
      const entries = { ...await read(), [key]: value }
      await atomicWriteText(file, seal.encrypt(JSON.stringify(entries)).toString('base64'))
    },
  }
}

export function createProcessClosureHost(input: {
  userData: string
  profileBinding: string
  seal: Seal
  processes: Processes
  currentOwner: DesktopClosureReceiptPorts['currentOwner']
  clearAuthMirror(owner: string): Promise<void>
}) {
  const { processes, profileBinding, currentOwner } = input
  const secrets = windowClosureSecrets(input.userData, input.seal)
  return createClosureHost({
    async retireLocal(owner) {
      // Fence new work and drain the account slot before removing anything the process can touch.
      await processes.markDeleted(owner)
      const directory = accountDirectory(input.userData, owner)
      removeStoredFile(signOutRecordBeside(directory))
      await removeClosureOwnerDirectory(dirname(directory), owner)
      removeStoredFile(accountKeyFile(input.userData, owner))
    },
    profileBinding, secrets, currentOwner,
    stopOwner: processes.hold,
    recheckStopped: processes.hold,
    restoreHold: processes.hold,
    steps: [{ name: 'window-auth', async run({ ownerId }) {
      await input.clearAuthMirror(ownerId)
      return true
    } }],
    // The process owns the entire account tree. No mixed session records need attribution here.
    retained: async () => [],
  })
}
