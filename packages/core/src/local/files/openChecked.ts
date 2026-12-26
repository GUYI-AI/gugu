import { constants } from 'node:fs'
import { open, readlink, type FileHandle } from 'node:fs/promises'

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
