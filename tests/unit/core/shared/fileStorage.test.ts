import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_FILE_STORAGE, deviceUploads, parseFileStorage } from '../../../../packages/core/src/shared/fileStorage'
import { setCoreLoggerFactory } from '../../../../packages/core/src/log'

describe('file storage settings', () => {
  it('reads the account setting without a per-account upload switch', () => {
    expect(parseFileStorage({})).toEqual(DEFAULT_FILE_STORAGE)
    // A key another client version wrote (the retired temporary-transfer settings among them) is ignored, not read as part of the setting.
    expect(parseFileStorage({ file_storage: { temporary_retention: '1d', retention: 'read-once', temporary_transfer: false, proactive_upload: true } }))
      .toEqual({ temporary_retention: '1d' })
    expect(() => parseFileStorage({ file_storage: { temporary_retention: 'read-once' } })).toThrow('malformed')
  })

  // owner 11-28 D4: the cost is cloud download traffic, so a server reached over SSH keeps by default.
  it('with no choice of its own, a desktop and a tunnel host upload, an SSH host keeps', () => {
    for (const config of [{}, { device_file_upload: { other: false } }]) {
      expect(deviceUploads(config, 'desk', undefined)).toBe(true)
      expect(deviceUploads(config, 'tunnel', 'tunnel')).toBe(true)
      expect(deviceUploads(config, 'ssh', 'ssh')).toBe(false)
    }
  })

  it('a device\'s own choice wins either way, and is that device\'s alone', () => {
    const config = { device_file_upload: { ssh: true, desk: false } }
    expect(deviceUploads(config, 'ssh', 'ssh')).toBe(true)
    expect(deviceUploads(config, 'desk', undefined)).toBe(false)
    expect(deviceUploads(config, 'other', 'ssh')).toBe(false)
    expect(deviceUploads(config, 'other', 'tunnel')).toBe(true)
    expect(deviceUploads(config, 'other', undefined)).toBe(true)
  })

  it('a malformed device choice reads as the default, so attachments from that device still go, and is logged once', () => {
    const warn = vi.fn()
    const restore = setCoreLoggerFactory(() => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }))
    try {
      for (const config of [{ device_file_upload: [] }, { device_file_upload: 'yes' }, { device_file_upload: { desk: 'false' } }]) {
        expect(deviceUploads(config, 'desk', undefined)).toBe(true)
        expect(deviceUploads(config, 'desk', 'ssh')).toBe(false)
      }
      expect(warn).toHaveBeenCalledTimes(3)
      expect(warn.mock.calls[2][0]).toMatchObject({ deviceId: 'desk', value: '{"desk":"false"}' })
    } finally { restore() }
  })
})
