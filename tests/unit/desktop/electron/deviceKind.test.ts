import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { deviceKind } from '../../../../apps/desktop/shared/device-kind'
import { desktopMainEntries, webHostEntries } from '../../../../scripts/build/product-build-entries.mts'

const desktop = path.resolve(import.meta.dirname, '../../../../apps/desktop')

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
  it('is declared by the window and the web host entries before they load anything of their own', () => {
    for (const entry of [desktopMainEntries.main, webHostEntries['task-host']]) {
      const code = fs.readFileSync(path.join(desktop, entry), 'utf8')
      expect(code, entry).not.toMatch(/^import\s/m)
      const declared = code.indexOf("process.env.GUGU_DEVICE_KIND = 'desktop'")
      expect(declared, entry).toBeGreaterThanOrEqual(0)
      expect(declared, entry).toBeLessThan(code.search(/import\('\./))
      // Nor is the machine's home taken from whatever started it: only the window gives one, to its accounts' processes.
      expect(code.indexOf('delete process.env.GUGU_MACHINE_HOME'), entry).toBeGreaterThan(declared)
    }
  })
})
