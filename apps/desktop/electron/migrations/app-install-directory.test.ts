import { afterEach, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasInstalledAppDirectory, migrateAppInstallDirectory } from '../session/main/migrations/app-install-directory'

const profiles: string[] = []
function profile() {
  const root = mkdtempSync(join(tmpdir(), 'app-install-directory-'))
  profiles.push(root)
  return { root, old: join(root, 'task-extensions'), apps: join(root, 'apps'), done: join(root, 'migrations', 'app-install-directory-v1.done') }
}
afterEach(() => { for (const dir of profiles.splice(0)) rmSync(dir, { recursive: true, force: true }) })

it('upgrades existing installations and keeps a writable downgrade path on every boot', () => {
  const { root, old, apps, done } = profile()
  mkdirSync(join(old, 'notes'), { recursive: true })
  writeFileSync(join(old, 'notes', 'manifest.json'), 'installed')
  writeFileSync(join(old, '.open-with-defaults.json'), '{}')
  expect(hasInstalledAppDirectory(root)).toBe(true)
  migrateAppInstallDirectory(root)
  expect(realpathSync(old)).toBe(realpathSync(apps))
  expect(readFileSync(join(apps, 'notes', 'manifest.json'), 'utf8')).toBe('installed')
  writeFileSync(join(old, '.open-with-defaults.json'), 'changed by previous version')
  const marked = statSync(done).mtimeMs
  migrateAppInstallDirectory(root)
  expect(readFileSync(join(apps, '.open-with-defaults.json'), 'utf8')).toBe('changed by previous version')
  expect(statSync(done).mtimeMs).toBe(marked)
})

it('recovers between rename and creation of the downgrade link', () => {
  const { root, old, apps, done } = profile()
  mkdirSync(old)
  renameSync(old, apps)
  expect(hasInstalledAppDirectory(root)).toBe(true)
  migrateAppInstallDirectory(root)
  expect(realpathSync(old)).toBe(realpathSync(apps))
  expect(existsSync(done)).toBe(true)
})

it('leaves both directories intact on conflict and retries once it is resolved', () => {
  const { root, old, apps, done } = profile()
  for (const dir of [old, apps]) {
    mkdirSync(dir)
    writeFileSync(join(dir, 'record'), dir)
  }
  expect(() => migrateAppInstallDirectory(root)).toThrow(/single directory/)
  for (const dir of [old, apps]) expect(readFileSync(join(dir, 'record'), 'utf8')).toBe(dir)
  expect(existsSync(done)).toBe(false)
  renameSync(apps, join(root, 'saved'))
  migrateAppInstallDirectory(root)
  expect(readFileSync(join(apps, 'record'), 'utf8')).toBe(old)
})

it('identifies a fresh profile before giving both clients the same install directory', () => {
  const { root, old, apps } = profile()
  expect(hasInstalledAppDirectory(root)).toBe(false)
  migrateAppInstallDirectory(root)
  expect(realpathSync(old)).toBe(realpathSync(apps))
})
