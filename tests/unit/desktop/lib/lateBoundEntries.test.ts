import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Four lower modules receive a function at load time instead of importing the module that owns it (cycle cuts).
// The readers must fail loudly until registration, and each registration line must stay in a module that the
// renderer entry reaches through static imports, so it runs before anything reads the entry.

const ROOT = new URL('../../../../', import.meta.url)
const source = (path: string) => readFileSync(new URL(path, ROOT), 'utf8')
const STATIC = 'the registration must stay in a module the entry loads statically'

describe('late-bound entries before and after registration', () => {
  beforeEach(() => { vi.resetModules() })

  it('phone App host: rejects until a loader is set, then loads through it on demand', async () => {
    const { loadPhoneHost, setPhoneHostLoader } = await import('../../../../apps/desktop/src/lib/phoneHost')
    await expect(loadPhoneHost()).rejects.toThrow('The phone App host loader is not registered')
    const host = { openPhoneLink: vi.fn(), phoneLinkScheme: () => 'gugu' }
    const load = vi.fn(async () => host)
    setPhoneHostLoader(load)
    expect(load).not.toHaveBeenCalled()
    await expect(loadPhoneHost()).resolves.toBe(host)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['iosOwnerSnapshotEntry', 'iosOwnerSnapshot'],
    ['androidPushSignOutEntry', 'prepareAndroidPushSignOut'],
    ['phoneClosureQuiesceEntry', 'quiescePhoneForAccountClosure'],
    ['closedPhoneOwnerQuiesceEntry', 'quiesceClosedPhoneOwner'],
  ] as const)('mobile runtime %s: throws until registered, then returns the function', async (exportName, entryName) => {
    const registry = await import('../../../../apps/desktop/src/platform/mobileRuntimeRegistry')
    const entry = registry[exportName]
    expect(() => entry.get()).toThrow(`Mobile runtime entry is not registered: ${entryName}`)
    const fn = vi.fn()
    entry.register(fn)
    expect(entry.get()).toBe(fn)
  })

  it('remote question responder: throws until registered, then returns the function', async () => {
    const { registerRemoteQuestionResponder, remoteQuestionResponder } = await import('../../../../apps/desktop/src/lib/questionCardRemote')
    expect(() => remoteQuestionResponder()).toThrow('The remote question responder is not registered')
    const responder = vi.fn()
    registerRemoteQuestionResponder(responder)
    expect(remoteQuestionResponder()).toBe(responder)
  })

  it('session timeline page: throws until registered, then returns the component', async () => {
    const { registerSessionTimelinePage, sessionTimelinePage } = await import('../../../../apps/desktop/src/components/session-watch/sessionTimelinePageRegistry')
    expect(() => sessionTimelinePage()).toThrow('SessionTimelinePage is not loaded')
    const Page = () => null
    registerSessionTimelinePage(Page)
    expect(sessionTimelinePage()).toBe(Page)
  })
})

describe('registration lines stay in the modules the entries load statically', () => {
  it.each([
    ['apps/desktop/src/main.tsx', "import { wireMainRendererViews } from './components/wire-shared-preview-views'"],
    ['apps/desktop/src/main.tsx', 'wireMainRendererViews()'],
    ['apps/desktop/src/components/wire-shared-preview-views.ts', "setPhoneHostLoader(() => import('./appSlot/phoneAppHost'))"],
    ['apps/desktop/src/mobile/ios-runtime/startIOSOwnerPublication.ts', 'iosOwnerSnapshotEntry.register('],
    ['apps/desktop/src/mobile/android-push/startAndroidPush.ts', 'androidPushSignOutEntry.register('],
    ['apps/desktop/src/mobile/phone-device/phoneDeviceRuntime.ts', 'phoneClosureQuiesceEntry.register('],
    ['apps/desktop/src/mobile/phone-device/phoneDeviceRuntime.ts', 'closedPhoneOwnerQuiesceEntry.register('],
    ['apps/desktop/src/lib/sessionpageRpc.ts', 'registerRemoteQuestionResponder('],
    ['apps/desktop/src/components/session-watch/SessionTimelinePage.tsx', 'registerSessionTimelinePage('],
  ])('%s contains %s', (path, line) => {
    expect(source(path), `${path} must contain ${line}: ${STATIC}`).toContain(line)
  })
})
