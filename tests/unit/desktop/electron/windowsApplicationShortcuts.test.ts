import type { ShortcutDetails } from 'electron'
import { describe, expect, it } from 'vitest'
import { shouldChangeShortcut } from '../../../../apps/desktop/electron/windows-application-shortcuts'

const exe = 'C:\\Apps\\Example\\example.exe'
const install = {
  exe, appId: 'org.example.app', description: 'Example client', productName: 'Example',
  shortcutName: 'Example', originalIcon: exe,
}
const previous = 'C:\\Apps\\Example\\resources\\application-icons\\previous.ico'
const next = 'C:\\Apps\\Example\\resources\\application-icons\\next.ico'
const link: ShortcutDetails = {
  appUserModelId: install.appId, target: exe, cwd: 'C:\\Apps\\Example', description: install.description,
  args: '', icon: exe, iconIndex: 0,
}

describe('Windows application shortcut ownership', () => {
  it('accepts the installed link or a previously applied icon, including one removed in an update', () => {
    expect(shouldChangeShortcut({ ...link, target: exe.toUpperCase() }, install, false, [], next)).toBe(true)
    expect(shouldChangeShortcut({ ...link, icon: previous }, install, false, [previous], next)).toBe(true)
    expect(shouldChangeShortcut({ ...link, icon: next }, install, true, [next], next)).toBe(false)
  })

  it('recognizes Explorer pins without an explicit icon or description only in pin locations', () => {
    const pin = { ...link, icon: '', description: '' }
    expect(shouldChangeShortcut(pin, install, true, [], next)).toBe(true)
    expect(shouldChangeShortcut(pin, install, false, [], next)).toBe(false)
  })

  it('restores only a recorded change, preserving the original distributor icon', () => {
    const originalIcon = 'C:\\Local\\Example.ico'
    const branded = { ...install, originalIcon }
    expect(shouldChangeShortcut({ ...link, icon: originalIcon }, branded, false, [], next)).toBe(true)
    expect(shouldChangeShortcut({ ...link, icon: previous }, branded, true, [previous], originalIcon)).toBe(true)
    expect(shouldChangeShortcut(link, branded, true, [previous], originalIcon)).toBe(false)
  })

  const protectedLinks: Partial<ShortcutDetails>[] = [
    { appUserModelId: '' }, { appUserModelId: 'org.example.app.beta' },
    { target: 'D:\\Apps\\Example\\example.exe' }, { target: exe + '.other' },
    { args: '--profile=personal' }, { args: ' ' }, { cwd: 'D:\\Work' }, { description: 'Custom' },
    { icon: 'D:\\Personal.ico' }, { iconIndex: 1 }, { icon: previous },
  ]
  it.each(protectedLinks)('leaves a different identity, launch or user customization intact (%o)', changes => {
    for (const pinned of [true, false]) {
      expect(shouldChangeShortcut({ ...link, ...changes }, install, pinned, [], next)).toBe(false)
    }
  })
})
