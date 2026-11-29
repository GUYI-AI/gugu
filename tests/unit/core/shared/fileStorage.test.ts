import { describe, expect, it } from 'vitest'
import { DEFAULT_FILE_STORAGE, deviceUploads, parseFileStorage } from '../../../../packages/core/src/shared/fileStorage'

describe('file storage settings', () => {
  it('reads the account setting without a per-account upload switch', () => {
    expect(parseFileStorage({})).toEqual(DEFAULT_FILE_STORAGE)
    // A key another client version wrote is ignored, not read as part of the setting.
    expect(parseFileStorage({ file_storage: { retention: '1d', proactive_upload: true } })).toEqual({ ...DEFAULT_FILE_STORAGE, retention: '1d' })
  })

  it('a device uploads by its own choice, else by how it is reached', () => {
    const config = { device_file_upload: { ssh: true, desk: false } }
    expect(deviceUploads(config, 'ssh', 'ssh')).toBe(true)
    expect(deviceUploads(config, 'desk', undefined)).toBe(false)
    expect(deviceUploads(config, 'other', 'ssh')).toBe(false)
    expect(deviceUploads(config, 'other', 'tunnel')).toBe(true)
    expect(deviceUploads({}, 'other', undefined)).toBe(true)
  })

  it('a malformed device choice reads as the default, so attachments from that device still go', () => {
    for (const config of [{ device_file_upload: [] }, { device_file_upload: 'yes' }, { device_file_upload: { desk: 'yes' } }]) {
      expect(deviceUploads(config, 'desk', undefined)).toBe(true)
      expect(deviceUploads(config, 'desk', 'ssh')).toBe(false)
    }
  })
})
