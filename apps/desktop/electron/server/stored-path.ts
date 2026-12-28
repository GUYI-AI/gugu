import fs from 'node:fs'
import path from 'node:path'
import { dataPath } from '@gugu/core/local/state/localData'

/**
 * Reads an account's file: its absence (ENOENT) alone gives `undefined`; any other error (a parent that is not a
 * directory, a permission error) is thrown — ❌ `existsSync`, `statSync({ throwIfNoEntry: false })`, which read those as
 * absent.
 */
export function ifPresent<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export const storedPathPresent = (file: string): boolean => ifPresent(() => fs.statSync(file)) !== undefined

export const removeStoredFile = (file: string): void => ifPresent(() => fs.rmSync(file))

/** The window's record that an account was signed out: `<userData>/account-sign-outs/<id>`, beside its directory `<userData>/accounts/<id>`. */
export const signOutRecordBeside = (directory: string): string =>
  dataPath(path.dirname(path.dirname(directory)), 'account-sign-outs', path.basename(directory))
