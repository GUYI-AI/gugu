import { expect, it, vi } from 'vitest'
import { createDesktopAccountChangeHandler } from '../../../../apps/desktop/electron/runtime-auth-provider'

/** The account-change handler with every effect a spy, signed in as whoever `account` says. */
function handler() {
  const account: { id: string | null } = { id: null }
  const effects = {
    notifyPublication: vi.fn(),
    state: { pushedHumanAuth: undefined, emdashBridgeModule: null },
    markRendererAccountKnown: vi.fn(),
    resumeClosure: vi.fn(),
    wakeQuestions: vi.fn(async () => undefined),
    notifyExternalImport: vi.fn(),
    resumeDeclaredUploads: vi.fn(),
    invalidateProjection: vi.fn(),
    accountId: () => account.id,
    adoptCloudSessionNames: vi.fn(async () => undefined),
    notifyNativeFiles: vi.fn(async () => undefined),
    refreshRealtimeAuth: vi.fn(async () => undefined),
    notifyDevice: vi.fn(),
    notifyTunnels: vi.fn(),
    localDeviceId: vi.fn(async () => undefined),
    handOffWechat: vi.fn(),
    refreshPlatformCredentials: vi.fn(),
  }
  return { account, effects, changed: createDesktopAccountChangeHandler(effects) }
}

it('tells native publication a token refresh of the same account apart from a change of account', () => {
  const { account, effects, changed } = handler()
  account.id = 'user-a'; changed() // signed in
  changed(); changed() // the hourly token refreshes
  account.id = 'user-b'; changed() // another account
  account.id = null; changed() // signed out
  account.id = 'user-b'; changed() // and back in as the same person
  expect(effects.notifyPublication.mock.calls.map(([same]) => same)).toEqual([false, true, true, false, false, false])
})

it('still hands every refreshed token to what needs it', () => {
  const { account, effects, changed } = handler()
  account.id = 'user-a'; changed(); changed()
  for (const effect of [effects.refreshRealtimeAuth, effects.notifyDevice, effects.notifyTunnels, effects.invalidateProjection,
    effects.resumeDeclaredUploads, effects.refreshPlatformCredentials, effects.wakeQuestions]) expect(effect).toHaveBeenCalledTimes(2)
})
