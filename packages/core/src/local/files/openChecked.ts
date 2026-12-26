import { constants } from 'node:fs'
import { open, readlink, realpath, type FileHandle } from 'node:fs/promises'
import { sep } from 'node:path'

/** macOS `O_NOFOLLOW_ANY` (sys/fcntl.h): the open fails if any part of the path is a link. */
const NO_LINK_ANYWHERE = 0x20000000

/**
 * @@@open-checked - reads the very file that was checked, in a folder a sandboxed agent can change. It can put a link there
 * between a check and an open, so the file is opened here, once, and the system says where the open file is: a path looked
 * up again could be another file by then. `allowed` answers with a path's real one, or throws.
 */
export async function openChecked(path: string, allowed: (path: string) => Promise<string>): Promise<FileHandle> {
  const mac = process.platform === 'darwin'
  // Not waiting: opening a pipe would wait for its other end.
  const file = await open(await allowed(path), constants.O_RDONLY | constants.O_NONBLOCK | (mac ? NO_LINK_ANYWHERE : 0))
  try {
    // Windows does not say; no sandbox runs there.
    if (process.platform === 'linux') await allowed(await readlink(`/proc/self/fd/${file.fd}`))
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

/** A sandboxed session's own folder, the first one in the path: the agent can make more of that name inside it. */
const OWN_FOLDER = /^.*?\/sandbox-homes\/[^/]+(?=\/)/
/** A sandboxed session's record beyond this is not read: its agent can write anything there. */
export const LARGEST_RECORD = 256 * 1024 * 1024

/**
 * Opens an engine's record. One of a sandboxed session is read only as an ordinary file of its own folder and of a
 * bearable size; anything else in its place counts as no record there (ENOENT).
 */
export async function openRecord(path: string, flags: string | number = 'r'): Promise<FileHandle> {
  const own = OWN_FOLDER.exec(path)?.[0]
  if (!own) return open(path, flags)
  const none = () => Object.assign(new Error(`Not a record of this sandboxed session: ${path}`), { code: 'ENOENT' })
  const folder = await realpath(own)
  const file = await openChecked(path, async (named) => {
    const real = await realpath(named)
    if (!real.startsWith(folder + sep)) throw none()
    return real
  })
  const info = await file.stat()
  if (info.isFile() && info.size <= LARGEST_RECORD) return file
  await file.close()
  throw none()
}
