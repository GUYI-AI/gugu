import { createHash } from 'node:crypto'
import { constants, createReadStream, type BigIntStats } from 'node:fs'
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, rename, rm, rmdir } from 'node:fs/promises'
import { platform } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path'
import { fileOriginPath, forgetOpenedOrigin, recordFileOrigin } from '@gugu/core/local/files/fileSnapshots'
import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
import { acquireStateLock } from '@gugu/core/local/state/fileLocks'
import { atomicWriteText } from '@gugu/core/local/state/paths'
import { fileRefKey, type FileContext } from '@gugu/core/shared/fileResolver'
import { coreLogger } from '@gugu/core/log'
import { homePath } from '@gugu/core/local/state/localData'

export async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  return hash.digest('hex')
}

const code = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code
const missing = (error: unknown) => { if (code(error) === 'ENOENT') return null; throw error }
const inspect = (path: string) => lstat(path, { bigint: true }).catch(missing)
const stamp = (file: BigIntStats) => [file.dev, file.ino, file.birthtimeNs, file.mtimeNs, file.size].join(':')
const receipt = (home: string, path: string) => requireAgentFileAccess(homePath(home, 'file-opened', createHash('sha256').update(path).digest('hex')))

// An explicit save belongs to one reader and entry. Unlike a managed copy it never authorizes a later overwrite.
function saveReceipt(home: string, { actor, ref }: FileContext) {
  const key = JSON.stringify([actor.accountId, actor.actorId, fileRefKey(ref)])
  return requireAgentFileAccess(homePath(home, 'file-saved', createHash('sha256').update(key).digest('hex')))
}

export async function rememberSave(home: string, context: FileContext, sha: string, path: string) {
  const file = await inspect(path)
  if (!file?.isFile()) return
  await atomicWriteText(await saveReceipt(home, context), JSON.stringify({ path, sha, stamp: stamp(file) }))
}

export async function savedCopy(home: string, context: FileContext, sha: string): Promise<string | null> {
  // A receipt is only evidence for Reveal. Losing it or access to its destination cannot prevent a new save.
  try {
    const text = await readFile(await saveReceipt(home, context), 'utf8').catch(missing)
    if (!text) return null
    const saved = JSON.parse(text) as { path: string; sha: string; stamp: string } | null
    if (saved?.sha !== sha || typeof saved.path !== 'string' || !isAbsolute(saved.path)) return null
    const file = await inspect(saved.path)
    if (!file?.isFile() || stamp(file) !== saved.stamp) return null
    await requireAgentFileAccess(saved.path)
    return saved.path
  } catch (error) {
    coreLogger('open-file').warn({ code: code(error) }, 'Cannot verify the last saved copy')
    return null
  }
}

// Origins also include uploads. Only an external open that linked its own staged inode issues a receipt.
async function writtenAt(home: string, path: string) {
  const text = await readFile(await receipt(home, path), 'utf8').catch(missing)
  if (!text) return null
  try {
    const value = JSON.parse(text) as { sha: string; stamp: string } | null
    return value && /^[0-9a-f]{64}$/.test(value.sha) && typeof value.stamp === 'string' ? value : null
  } catch { return null }
}

async function currentCopy(home: string, root: string, sha: string) {
  const path = await fileOriginPath(home, sha, 'file-opened-paths')
  if (!path || relative(root, path).startsWith('..') || isAbsolute(relative(root, path))) return null
  if ((await writtenAt(home, path))?.sha !== sha) return null
  await requireAgentFileAccess(path)
  return (await inspect(path))?.isFile() ? path : null
}

function * names(path: string) {
  const ext = extname(path), stem = path.slice(0, path.length - ext.length)
  yield path
  for (let n = 2; n <= 1000; n++) yield stem + ' (' + n + ')' + ext
}

const unsupported = (error: unknown) => ['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP', 'EXDEV'].includes(code(error) ?? '')

async function linkAvailable(original: string, path: string) {
  for (const dest of names(path)) {
    await requireAgentFileAccess(dest)
    try { await link(original, dest); return dest }
    catch (error) { if (code(error) !== 'EEXIST') throw error }
  }
  return null
}

// A save can claim the original name even while we hold the original. Never rename over it on recovery.
async function restore(original: string, path: string) {
  try {
    const dest = await linkAvailable(original, path)
    if (!dest) throw new Error('No free name for ' + path)
    await rm(original)
    if (dest !== path) coreLogger('open-file').warn({ path, preserved: dest }, 'Original name occupied; previous file preserved alongside')
    return dest
  } catch (error) {
    throw new Error('Could not restore ' + path + '; previous file preserved at ' + original, { cause: error })
  }
}

type Publication = { root: string; home: string; partial: string; sha: string; stamp: string }

async function install({ home, partial, sha, stamp }: Publication, path: string, replacing: boolean) {
  const marker = await receipt(home, path)
  if (!replacing) await rm(marker, { force: true })
  await requireAgentFileAccess(path)
  try { await link(partial, path) }
  catch (error) {
    if (code(error) === 'EEXIST') return false
    if (replacing || !unsupported(error)) throw error
    // No hard links on this volume. Only create a separate file; do not infer its identity after the copy.
    try { await copyFile(partial, path, constants.COPYFILE_EXCL); return true }
    catch (cause) { if (code(cause) === 'EEXIST') return false; throw cause }
  }
  await recordFileOrigin(home, sha, path, 'file-opened-paths')
  await atomicWriteText(marker, JSON.stringify({ sha, stamp }))
  return true
}

async function reservePrevious(root: string, path: string) {
  const folder = join(await requireAgentFileAccess(root), 'Previous versions')
  if (await requireAgentFileAccess(folder) !== folder) return null
  await mkdir(folder, { recursive: true, mode: 0o700 })
  return (await inspect(folder))?.isDirectory() ? linkAvailable(path, join(folder, basename(path))) : null
}

// The public name may now belong to another writer. Inspect and unlink only inside our escrow.
async function releasePrevious(backup: string, dir: string, expected: string) {
  const held = join(dir, 'reserved')
  try { await rename(backup, held) }
  catch { return } // If the move fails, leave the entry alone.
  const moved = await lstat(held, { bigint: true })
  if (moved.nlink > 1n && stamp(moved) === expected) await rm(held)
  else await restore(held, backup)
}

async function replace(next: Publication, path: string, old: { sha: string; stamp: string }) {
  const dir = await mkdtemp(join(dirname(path), '.open-')), original = join(dir, 'original')
  let backup: string | null = null
  try {
    // Both the group and the recovery folder must accept exclusive links before the move.
    const probe = join(dir, 'probe')
    try { await link(next.partial, probe) }
    catch (error) { if (unsupported(error)) return false; throw error }
    await rm(probe)
    backup = await reservePrevious(next.root, path).catch(error => {
      if (unsupported(error) || ['EEXIST', 'ENOTDIR', 'EACCES', 'EROFS'].includes(code(error) ?? '')) return null
      throw error
    })
    if (!backup) return false
    await rename(path, original)
    let installed = false
    try {
      // The name is no longer ours even if we find an edit and must restore it beside a new arrival.
      await rm(await receipt(next.home, path), { force: true })
      await forgetOpenedOrigin(next.home, old.sha, path)
      const moved = await lstat(original, { bigint: true })
      if (moved.isFile() && stamp(moved) === old.stamp && await fileSha256(original) === old.sha) {
        installed = await install(next, path, true)
        // A writer may still save through the old handle. Leave the reserved name in place
        // only if it still reaches that unedited inode after publication.
        const kept = installed && await inspect(backup)
        if (kept && stamp(kept) === old.stamp && stamp(await lstat(original, { bigint: true })) === old.stamp) {
          await rm(original)
          backup = null
          return true
        }
      }
    } catch (error) {
      const preserved = await restore(original, path)
      if (preserved !== path) throw new Error(String(error) + '; previous file preserved at ' + preserved, { cause: error })
      throw error
    }
    if (await restore(original, path) === path) {
      // The empty stamp can never match stamp(held): this association is for reopening only.
      await recordFileOrigin(next.home, old.sha, path, 'file-opened-paths')
      await atomicWriteText(await receipt(next.home, path), JSON.stringify({ sha: old.sha, stamp: '' }))
    }
    return installed
  } finally {
    if (backup) await releasePrevious(backup, dir, old.stamp)
    // Never recursively remove an escrow: an unsuccessful recovery leaves the only copy there.
    await rmdir(dir).catch(error => { if (code(error) !== 'ENOTEMPTY') throw error })
  }
}

async function select(next: Publication, requested: string) {
  let busy: unknown
  for (const path of names(requested)) {
    await requireAgentFileAccess(path)
    const held = await inspect(path)
    if (!held) {
      try { if (await install(next, path, false)) return { path, saved: true } }
      catch (error) { throw busy ?? error }
      continue
    }
    if (busy || !held.isFile()) continue
    if (await fileSha256(path) === next.sha) return { path, saved: false }
    const old = await writtenAt(next.home, path)
    if (!old || old.stamp !== stamp(held)) continue
    try { if (await replace(next, path, old)) return { path, saved: true } }
    catch (error) {
      const locked = code(error) === 'EBUSY' || (platform() === 'win32' && ['EPERM', 'EACCES'].includes(code(error) ?? ''))
      if (!locked || !(held.mode & 0o200n)) throw error
      busy = error
    }
  }
  throw busy ?? new Error('No free name for ' + requested)
}

// All aliases, including numbered names, share one publication queue. Network reads run outside the lock.
async function serialized<T>(root: string, work: () => Promise<T>) {
  const release = await acquireStateLock(await requireAgentFileAccess(root), 'publish external copy')
  try { return await work() } finally { await release() }
}

type Handoff = (path: string) => Promise<void>

export function openedCopy(home: string, root: string, sha: string, handoff?: Handoff) {
  return serialized(root, async () => {
    const path = await currentCopy(home, root, sha)
    if (path) await handoff?.(path)
    return path
  })
}

export function publishOpenedCopy(home: string, root: string, path: string, sha: string, partial: string, handoff?: Handoff) {
  return serialized(root, async () => {
    const previous = await currentCopy(home, root, sha)
    const opened = previous ? { path: previous, saved: false }
      : await select({ root, home, partial, sha, stamp: stamp(await lstat(partial, { bigint: true })) }, path)
    await handoff?.(opened.path)
    return opened
  })
}
