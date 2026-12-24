// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ check: vi.fn(), request: vi.fn() }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: {
  systemPermissions: ['notifications'], checkSystemPermission: mocks.check, requestSystemPermission: mocks.request,
  androidNotificationSettings: { read: async () => ({ enabled: false }) },
  subscribeAppForeground: () => () => {},
} }))

async function load() {
  vi.resetModules()
  return {
    ...await import('../../../../apps/desktop/src/lib/notificationDiagnostics'),
    ...await import('../../../../apps/desktop/src/lib/systemPermissions'),
  }
}

describe('Android notifications reported off', () => {
  beforeEach(() => { localStorage.clear(); mocks.check.mockReset(); mocks.request.mockReset().mockResolvedValue('prompt') })

  it('is no problem before anyone was asked', async () => {
    mocks.check.mockResolvedValue('prompt')
    const { androidNotificationProblem } = await load()
    await expect(androidNotificationProblem.fetch(false)).resolves.toEqual({ problem: null })
  })

  it('was switched off once the person has been asked, though the system still says "prompt"', async () => {
    mocks.check.mockResolvedValue('prompt')
    const { androidNotificationProblem, changeSystemPermission } = await load()
    await changeSystemPermission('notifications', 'prompt')
    await expect(androidNotificationProblem.fetch(false)).resolves.toEqual({ problem: 'app-disabled' })
  })

  it('was switched off when the system will not ask again, or never asks (Android 12 and older)', async () => {
    mocks.check.mockResolvedValue('blocked')
    const { androidNotificationProblem } = await load()
    await expect(androidNotificationProblem.fetch(false)).resolves.toEqual({ problem: 'app-disabled' })
  })
})
