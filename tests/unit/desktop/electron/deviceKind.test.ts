import { describe, expect, it } from 'vitest'
import { deviceKind } from '../../../../apps/desktop/electron/device-kind'

// @@@device-kind: the entry declares what device a process is; nothing infers it from the server mode.
describe('deviceKind', () => {
  it('is what the server entry declared', () => {
    expect(deviceKind({ GUGU_SERVER_MODE: '1', GUGU_DEVICE_KIND: 'server' })).toBe('server')
    expect(deviceKind({ GUGU_SERVER_MODE: '1', GUGU_DEVICE_KIND: 'desktop' })).toBe('desktop')
  })
  it('is the desktop for the desktop window, which no entry wraps', () => {
    expect(deviceKind({})).toBe('desktop')
  })
  it('fails for a server process the entry did not declare, and for an unknown kind', () => {
    expect(() => deviceKind({ GUGU_SERVER_MODE: '1' })).toThrow('did not declare')
    expect(() => deviceKind({ GUGU_DEVICE_KIND: 'phone' })).toThrow('neither server nor desktop')
  })
})
