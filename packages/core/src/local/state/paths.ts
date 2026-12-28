import { randomUUID } from 'node:crypto'
import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_HOME_NAME = '.gugu'

export function resolveGuguHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.GUGU_HOME
  if (explicit?.trim()) return explicit
  // @@@win-home (#34) - Windows doesn't set HOME (it uses USERPROFILE); fall back to os.homedir() so a
  const home = env.HOME?.trim() || homedir()
  if (!home) throw new Error('HOME is required to resolve GUGU_HOME')
  return join(home, DEFAULT_HOME_NAME)
}

/**
 * @@@computer-programs - What Gugu downloads and runs belongs to the computer, one copy for every account and server,
 * never to an account: an account's home lies about 64 characters deeper (`…/AppData/Roaming/<app>/accounts/<id>/home`),
 * which put programs' own files past Windows' limit of 260 characters. The window names the computer's home in
 * GUGU_TOOLS_HOME; a process without it runs in that home. Sign-ins, keys and settings stay in the account's folders.
 */
export function resolveToolsHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.GUGU_TOOLS_HOME?.trim() || resolveGuguHome(env)
}

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolveGuguHome(env)
}

export async function ensureStateDirs(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await mkdir(stateDir(env), { recursive: true })
}

const WINDOWS_FILE_LOCK_RETRY_DELAYS_MS = [10, 25, 50, 100, 200, 400] as const

export async function retryWindowsFileLock<T>(
  operation: () => Promise<T>,
  platform: NodeJS.Platform = process.platform,
  wait: (delayMs: number) => Promise<void> = (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)),
): Promise<T> {
  for (let retry = 0; retry <= WINDOWS_FILE_LOCK_RETRY_DELAYS_MS.length; retry += 1) {
    try {
      return await operation()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (
        platform !== 'win32' ||
        !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') ||
        retry >= WINDOWS_FILE_LOCK_RETRY_DELAYS_MS.length
      ) {
        throw error
      }
      await wait(WINDOWS_FILE_LOCK_RETRY_DELAYS_MS[retry])
    }
  }
  throw new Error('Windows file-lock retry loop exhausted unexpectedly')
}

/** Written whole beside `path` and renamed over it: a reader sees the old text or the new one, never part of either. */
export async function atomicWriteText(path: string, text: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, text, { encoding: 'utf8', mode })
    await chmod(tmpPath, mode)
    await retryWindowsFileLock(() => rename(tmpPath, path))
  } catch (error) {
    await unlink(tmpPath).catch(() => {})
    throw error
  }
}

const fileWrites = new Map<string, Promise<void>>()

/** Writes to one file, one after another in the order asked for; one that fails does not stop the next. */
export function oneWriterAtATime(file: string, write: () => Promise<void>): Promise<void> {
  const next = (fileWrites.get(file) ?? Promise.resolve()).catch(() => undefined).then(write)
  fileWrites.set(file, next)
  return next.finally(() => {
    if (fileWrites.get(file) === next) fileWrites.delete(file)
  })
}
