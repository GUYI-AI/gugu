import { beforeEach, expect, it, vi } from 'vitest'
import { initializeGroupDetailsEntryHint } from '@/lib/messages/groupDetailsEntryHint'

const device = vi.hoisted(() => ({ hint: null as boolean | null, version: null as string | null }))
vi.mock('@/lib/devicePreferences', () => ({
  readDevicePreferences: () => ({ groupDetailsEntryHint: device.hint }),
  writeDevicePreferences: ({ groupDetailsEntryHint }: { groupDetailsEntryHint: boolean }) => { device.hint = groupDetailsEntryHint },
}))
vi.mock('@/lib/devices/releaseNotes', () => ({ readLastSeenVersion: () => device.version }))
beforeEach(() => { device.hint = null; device.version = null })

it('an existing installation starts with the entry hints on', () => {
  device.version = '0.3.15'
  initializeGroupDetailsEntryHint()
  expect(device.hint).toBe(true)
})

it('a fresh installation stays off after release notes remember its first version and it restarts', () => {
  initializeGroupDetailsEntryHint()
  expect(device.hint).toBe(false)
  device.version = '0.3.17'
  initializeGroupDetailsEntryHint()
  expect(device.hint).toBe(false)
})

it.each([false, true])('preserves the explicit switch value %s across launches', enabled => {
  device.hint = enabled
  device.version = '0.3.16'
  initializeGroupDetailsEntryHint()
  expect(device.hint).toBe(enabled)
})
