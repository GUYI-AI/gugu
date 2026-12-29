import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { windowsLook } from '../../../../apps/desktop/electron/installed-look'

it('only uses a single Windows distributor file and leaves other files untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'installed-look-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  expect(windowsLook(root)).toBeNull()
  const dir = join(root, 'gugu-partner')
  mkdirSync(dir)
  writeFileSync(join(dir, 'notes.txt'), 'ignore')
  expect(windowsLook(root)).toBeNull()
  const icon = join(dir, 'Sunrise HQ.ico')
  writeFileSync(icon, 'file')
  expect(windowsLook(root)).toEqual({ name: 'Sunrise HQ', icon })
  writeFileSync(join(dir, 'second.ico'), 'file')
  expect(() => windowsLook(root)).toThrow('Expected one')
  expect(readFileSync(icon, 'utf8')).toBe('file')
})
