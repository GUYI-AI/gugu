import { copyFile, link, lstat, mkdir, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { resolveGuguHome } from '@gugu/core/local/state/paths'
import { homePath } from '@gugu/core/local/state/localData'
import { DEVICE_STORE, requireFileRevision, type FileRevision } from '@gugu/core/shared/fileResolver'
import { adoptProjectFiles, heldRecords, windowHeldFiles } from '../heldFileRecords'
import { fileSha256 } from '../openedFile'

const storeOf = (home: string) => homePath(resolveGuguHome({ GUGU_HOME: home }), 'project-files')
const present = (file: string) => lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false
  throw error
})

/**
 * @@@kept-files-carry - The window kept the copies of what a person sent from this computer (and, before accounts had
 * processes of their own, of everything kept here) in the machine's home, where no account's process reads: other devices
 * could not open those files. Before an account's process starts, the copies its records name move into its home.
 *
 * A copy's path is `.gugu/attachments/<sha>/<name>` (`projectFileImport.ts`), so the same path is the same bytes: a whole one already in the
 * account's home stays, and the same bytes under another name sit beside it. A copy leaves the machine's home only once
 * it is whole in the account's (a hard link, else a copy checked against its sha), and stays while another account's
 * records name it. One that fails is left where it is and tried at the next start; a second run finds nothing to do.
 */
export async function carryKeptFiles(machineHome: string, accountHome: string, accountId: string,
  warn: (detail: { file: string; error: string }) => void, stopped?: () => boolean): Promise<{ moved: number; left: number }> {
  const done = { moved: 0, left: 0 }
  if (resolve(machineHome) === resolve(accountHome)) return done
  const machine = await heldRecords({ GUGU_HOME: machineHome }), account = await heldRecords({ GUGU_HOME: accountHome })
  const kept = (records: Record<string, FileRevision> = {}) => Object.entries(records).filter(([, record]) => record.host_project_id === DEVICE_STORE)
  const others = new Set(Object.entries(machine).flatMap(([owner, records]) => owner === accountId ? [] : kept(records).map(([, record]) => record.relative_path)))
  const mine = new Map([...kept(machine[accountId]), ...kept(account[accountId])])
  for (const record of new Map([...mine.values()].map(record => [record.relative_path, record])).values()) {
    if (stopped?.()) break
    try {
      requireFileRevision(record)
      if (record.source !== 'local') continue
      const path = record.relative_path!
      const from = join(storeOf(machineHome), path), to = join(storeOf(accountHome), path)
      if (!await present(from)) continue
      // A send cut short can leave part of a file at its path.
      if (!await present(to) || await fileSha256(to) !== record.sha256) {
        await rm(to, { force: true })
        await mkdir(dirname(to), { recursive: true, mode: 0o700 })
        await link(from, to).catch(async () => {
          // Another volume, or a file system without hard links.
          const partial = `${to}.carrying`
          await copyFile(from, partial)
          if (await fileSha256(partial) !== record.sha256) throw new Error('The copy is not the file that was sent')
          await rename(partial, to)
        })
      }
      if (!others.has(path)) {
        await rm(from)
        await rmdir(dirname(from)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOTEMPTY') throw error })
      }
      done.moved++
    } catch (error) {
      done.left++
      warn({ file: record.relative_path!, error: String(error) })
    }
  }
  // The account's process finds a file by name or by bytes in these records, not only by asking the database.
  await adoptProjectFiles(Object.fromEntries(kept(machine[accountId])), accountId, windowHeldFiles({ GUGU_HOME: accountHome }))
  return done
}
