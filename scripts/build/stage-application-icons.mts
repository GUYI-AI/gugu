import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ApplicationIconInputError, isApplicationIconCommand, readIconRelease, releaseIconInputs } from './application-icon-catalog.mts'

/** Copy a pinned input into an isolated packaging checkout without modifying tracked source. */
export function stageApplicationIcons(root: string, source: string, expected = process.env.GUGU_APPLICATION_ICONS_SHA256): string {
  if (!source || !isAbsolute(source)) throw new ApplicationIconInputError('An absolute application icon directory is required')
  const { artwork, catalog, sha256 } = readIconRelease(source)
  if (expected !== undefined && expected !== sha256) throw new ApplicationIconInputError('Application icon fingerprint mismatch')
  const parent = join(root, '.local/application-icon-input')
  const target = join(parent, sha256)
  if (!existsSync(target)) {
    mkdirSync(parent, { recursive: true })
    const temporary = mkdtempSync(join(parent, '.staging-'))
    try {
      writeFileSync(join(temporary, 'application-icons.json'), JSON.stringify(catalog) + '\n')
      for (const [id, bytes] of artwork) writeFileSync(join(temporary, id + '.png'), bytes)
      renameSync(temporary, target)
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  }
  releaseIconInputs(root, sha256)
  return sha256
}

function stagingFailure(error: unknown): string {
  if (error instanceof ApplicationIconInputError) return error.message
  if (error instanceof SyntaxError) return 'Invalid application-icons.json syntax'
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z_0-9]+$/.test(error.code)) {
    const operation = 'syscall' in error && typeof error.syscall === 'string' && /^[a-z]+$/.test(error.syscall)
      ? error.syscall + ' ' : ''
    return operation + error.code
  }
  return 'Unexpected error while reading or writing the icon input'
}

if (isApplicationIconCommand(import.meta.url)) {
  try {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    console.log(stageApplicationIcons(root, process.argv[2]))
  } catch (error) {
    console.error('Application icon staging failed:', stagingFailure(error))
    process.exitCode = 1
  }
}
