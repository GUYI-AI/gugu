import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ status: vi.fn(), request: vi.fn() }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneDataActions', () => ({ nativePhoneData: native, readPhoneDataStatus: native.status }))
import { askForRecentPhotosOnce } from '../../../../apps/desktop/src/mobile/phone-device/recentPhotos'

const values = new Map<string, string>()
beforeEach(() => {
  vi.clearAllMocks(); values.clear()
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
})
afterEach(() => vi.unstubAllGlobals())
const status = (more = {}) => native.status.mockResolvedValue({ supported: true, images: false, videos: false, selected: false, ...more })

it('asks for photos the first time only, whatever the answer was', async () => {
  status()
  await askForRecentPhotosOnce(); await askForRecentPhotosOnce()
  expect(native.request.mock.calls).toEqual([[{ group: 'photos' }]])
})

it.each([{ images: true }, { selected: true }, { supported: false }])('does not ask when there is nothing to ask for: %o', async more => {
  status(more)
  await askForRecentPhotosOnce()
  expect(native.request).not.toHaveBeenCalled()
})
