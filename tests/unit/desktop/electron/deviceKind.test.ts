import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { deviceKind } from '../../../../apps/desktop/electron/device-kind'
import { desktopMainEntries, webHostEntries } from '../../../../scripts/build/product-build-entries.mts'

const desktop = path.resolve(import.meta.dirname, '../../../../apps/desktop')
const firstImport = (entry: string): string | undefined =>
  fs.readFileSync(path.join(desktop, entry), 'utf8').match(/^import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/m)?.[1]

// @@@device-kind: every entry declares what device its process is; nothing infers it, and an undeclared process fails.
describe('deviceKind', () => {
  it('is what the entry declared', () => {
    expect(deviceKind({ GUGU_DEVICE_KIND: 'server' })).toBe('server')
    expect(deviceKind({ GUGU_DEVICE_KIND: 'desktop' })).toBe('desktop')
  })
  it('fails for a process whose entry did not declare it, and for an unknown kind', () => {
    expect(() => deviceKind({})).toThrow('did not declare')
    expect(() => deviceKind({ GUGU_SERVER_MODE: '1' })).toThrow('did not declare')
    expect(() => deviceKind({ GUGU_DEVICE_KIND: 'phone' })).toThrow('neither server nor desktop')
  })
  it('is declared desktop by the window and the web host entries', () => {
    for (const entry of [desktopMainEntries.main, webHostEntries['task-host']]) {
      expect(firstImport(entry), entry).toBe('./desktop-device-kind')
    }
    expect(fs.readFileSync(path.join(desktop, 'electron/desktop-device-kind.ts'), 'utf8')).toContain("process.env.GUGU_DEVICE_KIND = 'desktop'")
  })
})
