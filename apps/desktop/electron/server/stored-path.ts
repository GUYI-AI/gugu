import fs from 'node:fs'
/**
 * Whether an account's file or directory is there: only its absence (ENOENT) says no. Any other error (a parent that
 * cannot be searched) is thrown — ❌ `existsSync`, which reads every error as absent.
 */
export function storedPathPresent(file: string): boolean {
  try {
    fs.statSync(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Removes an account's file; only its absence (ENOENT) is no error, written out here rather than left to `force: true`
 * (on Node 24.14 that also ignores ENOENT only, but it is not this code's contract to keep).
 */
export function removeStoredFile(file: string): void {
  try {
    fs.rmSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
