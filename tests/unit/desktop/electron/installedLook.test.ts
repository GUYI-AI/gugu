import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { macLook, windowsLook } from '../../../../apps/desktop/electron/installed-look'

function sample() {
  const root = mkdtempSync(join(tmpdir(), 'installed-look-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const bundle = join(root, 'Sunrise.app')
  mkdirSync(bundle)
  const own = join(bundle, 'Icon\r')
  const host = {
    bundleIcon: vi.fn(() => Buffer.from('custom Finder icon')),
    restoreBundleIcon: vi.fn((_png: Buffer) => { writeFileSync(own, ''); return true }),
  }
  const read = (version: string) => macLook(bundle, root, 'Gugu', version, () => host)
  return { root, own, host, read }
}

it('leaves an ordinary copy and a renamed copy without a custom icon alone', () => {
  const { root, host, read } = sample()
  expect(read('1')).toBeNull()
  expect(macLook(join(root, 'Gugu.app'), root, 'Gugu', '1', () => host)).toBeNull()
  expect(windowsLook(root)).toBeNull()
  expect(existsSync(join(root, 'gugu-partner'))).toBe(false)
  expect(host.bundleIcon).not.toHaveBeenCalled()
})

it('restores the icon on the first launch after an update, but respects manual removal', () => {
  const { own, host, read } = sample()
  writeFileSync(own, '')
  const look = read('1')
  expect(look?.name).toBe('Sunrise')
  expect(readFileSync(look!.icon, 'utf8')).toBe('custom Finder icon')
  rmSync(own)
  expect(read('2')).toEqual(look)
  expect(host.restoreBundleIcon).toHaveBeenCalledExactlyOnceWith(Buffer.from('custom Finder icon'))
  expect(read('2')).toEqual(look)
  rmSync(own)
  expect(read('2')).toBeNull()
  expect(read('3')).toBeNull()
  expect(host.restoreBundleIcon).toHaveBeenCalledOnce()
})

it('keeps the prior receipt if Finder refuses to apply the icon', () => {
  const { own, host, read } = sample()
  writeFileSync(own, '')
  read('1')
  rmSync(own)
  host.restoreBundleIcon.mockReturnValueOnce(false)
  expect(() => read('2')).toThrow('Finder refused')
  expect(read('2')?.name).toBe('Sunrise')
  expect(host.restoreBundleIcon).toHaveBeenCalledTimes(2)
})

it('only uses a single Windows distributor file and leaves other files untouched', () => {
  const { root } = sample()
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
