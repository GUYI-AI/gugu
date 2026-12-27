import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PhoneOsState } from '../../../../apps/desktop/src/mobile/phone-device/phoneActionCatalog'

const native = vi.hoisted(() => ({ requestPermissions: vi.fn(), healthRequest: vi.fn(), openSettings: vi.fn(), dataRequest: vi.fn() }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/nativePhoneActions', () => ({ nativePhoneActions: native, HEALTH_TYPES: [] }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneDataActions', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/mobile/phone-device/phoneDataActions')>(),
  nativePhoneData: { request: native.dataRequest },
}))
import { requestPhoneRequirement } from '../../../../apps/desktop/src/mobile/phone-device/phonePermissionActions'

function os(): PhoneOsState {
  return {
    runtime: { calendar: 'prompt', contacts: 'denied', location: 'prompt', coarseLocation: 'prompt' },
    special: { notification_listener: false, dnd_access: false, background_location: false, location_enabled: true, alarm_app: true, foreground: true },
    health: { supported: true, granted_types: [], background_supported: true, background_granted: false },
    data: { supported: true, sms: false, audio: false, images: false, videos: false, selected: false },
  }
}
beforeEach(() => {
  vi.clearAllMocks()
  native.requestPermissions.mockResolvedValue({ calendar: 'denied' }); native.openSettings.mockResolvedValue(undefined)
})

describe('one permission action shared by phone guide and settings', () => {
  it('routes an irrevocable runtime denial to app settings and uses the request dialog while allowed', async () => {
    await requestPhoneRequirement('contacts', os())
    expect(native.openSettings).toHaveBeenCalledWith({ target: 'app' })
    expect(native.requestPermissions).not.toHaveBeenCalled()
    await requestPhoneRequirement('calendar', os())
    expect(native.requestPermissions).toHaveBeenCalledWith({ permissions: ['calendar'] })
  })
  it('routes notification reading and DND to separate special settings', async () => {
    await requestPhoneRequirement('notification_listener', os()); await requestPhoneRequirement('dnd_access', os())
    expect(native.openSettings.mock.calls).toEqual([[{ target: 'notification_listener' }], [{ target: 'dnd' }]])
  })
  it('preserves partial photo permission instead of forcing a full-library grant', async () => {
    native.dataRequest.mockResolvedValue({ supported: true, images: false, videos: false, selected: true })
    await requestPhoneRequirement('photos', os())
    expect(native.dataRequest).toHaveBeenCalledWith({ group: 'photos' })
    expect(native.openSettings).not.toHaveBeenCalled()
  })
  it('propagates native failures', async () => {
    native.requestPermissions.mockRejectedValue(new Error('native unavailable'))
    await expect(requestPhoneRequirement('calendar', os())).rejects.toThrow('native unavailable')
  })
})
