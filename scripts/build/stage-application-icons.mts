import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readIconRelease, releaseIconInputs } from './application-icon-catalog.mts'

/** Copy a pinned input into an isolated packaging checkout without modifying tracked source. */
export function stageApplicationIcons(root: string, source: string, expected = process.env.GUGU_APPLICATION_ICONS_SHA256): string {
  if (!source || !isAbsolute(source)) throw new Error('An absolute application icon directory is required')
  const { artwork, catalog, sha256 } = readIconRelease(source)
  if (expected !== undefined && expected !== sha256) throw new Error('Application icon fingerprint mismatch')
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    console.log(stageApplicationIcons(root, process.argv[2]))
  } catch {
    console.error('Application icon staging failed. Check the pinned catalog, RGB PNG files and expected fingerprint.')
    process.exitCode = 1
  }
}
