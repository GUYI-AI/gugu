import { lstatSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { dataPath } from '@gugu/core/local/state/localData'

export const APP_INSTALL_DIRECTORY = 'apps'
const previousDirectory = 'task-extensions'
// A different account may start its migration during a scan. Check the source before the rename target.
export const APP_INSTALL_DIRECTORIES = [previousDirectory, APP_INSTALL_DIRECTORY] as const

/** Recognize only the failed forward rename. Other startup errors keep their original diagnostic. */
export function isBlockedAppInstallMove(error: unknown, userData: string): boolean {
  if (!(error instanceof Error)) return false
  const { code, syscall, path, dest } = error as NodeJS.ErrnoException & { dest?: string }
  return syscall === 'rename' && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')
    && path === dataPath(userData, previousDirectory) && dest === dataPath(userData, APP_INSTALL_DIRECTORY)
}

export function hasInstalledAppDirectory(userData: string): boolean {
  return APP_INSTALL_DIRECTORIES.some((name) => lstatSync(dataPath(userData, name), { throwIfNoEntry: false }) !== undefined)
}

/** Run after profile-age detection. An older client reaches the very same files through a directory link. */
export function migrateAppInstallDirectory(userData: string): void {
  const previous = dataPath(userData, previousDirectory)
  const current = dataPath(userData, APP_INSTALL_DIRECTORY)
  const oldEntry = lstatSync(previous, { throwIfNoEntry: false })
  const newEntry = lstatSync(current, { throwIfNoEntry: false })
  if (newEntry && !newEntry.isDirectory()) throw new Error(`Expected an App directory at ${current}`)
  if (oldEntry?.isSymbolicLink()) {
    if (!newEntry || realpathSync(previous) !== realpathSync(current)) {
      throw new Error(`Unexpected App directory link at ${previous}`)
    }
  } else {
    if (oldEntry && (!oldEntry.isDirectory() || newEntry)) {
      throw new Error(`App install migration requires a single directory. Inspect ${previous} and ${current} before restarting.`)
    }
    if (oldEntry) renameSync(previous, current)
    else if (!newEntry) mkdirSync(current, { recursive: true })
    // Junctions work for an ordinary Windows user. Keep POSIX profiles relocatable.
    try {
      symlinkSync(process.platform === 'win32' ? resolve(current) : APP_INSTALL_DIRECTORY, previous, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      if (oldEntry && !lstatSync(previous, { throwIfNoEntry: false })) renameSync(current, previous)
      throw error
    }
  }
  const dir = dataPath(userData, 'migrations')
  const done = join(dir, 'app-install-directory-v1.done')
  if (!lstatSync(done, { throwIfNoEntry: false })) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(done, '', { flag: 'wx' })
  }
}
