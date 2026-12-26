/**
 * Accounts in their own processes: an App install that asks the person is run by the account process, which has no
 * window. The window of this computer draws the sheet: the account process's half (emdash-bridge-loader.ts) asks it,
 * the window's half (app-bridge-relay.ts rendererAnswers) answers on its own channel.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rendererAnswers, setAppHostWindowChannel, type AppHostWindowChannel } from '../../../../apps/desktop/electron/session/main/core/apps/app-bridge-relay'
import { answerWith } from '../../../../apps/desktop/electron/foundation/server/window-calls'
import { adoptEmdashBridge } from '../../../../apps/desktop/electron/emdash-bridge-loader'

const callWindow = vi.hoisted(() => vi.fn<(method: string, params: unknown) => unknown>())

vi.mock('electron', () => ({ app: {} }))
vi.mock('../../../../apps/desktop/electron/foundation/server/window-calls', async original => ({ ...await original<object>(), callWindow }))
vi.mock('../../../../apps/desktop/shared/device-kind', () => ({ deviceKind: () => 'desktop' }))
vi.mock('../../../../apps/desktop/electron/ipc-bridge', () => ({
  invokeRendererApps: vi.fn(), isHostWindowFocused: vi.fn(), isHostWindowFullScreen: vi.fn(),
  onHostWindowFocusChange: vi.fn(), onHostWindowFullScreenChange: vi.fn(),
}))
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ error: vi.fn() }) }))
vi.mock('../../../../apps/desktop/electron/imagePreview', () => ({ clearPicturesToScale: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/harness-catalog-probe-env', () => ({
  buildProbePlatformCredentials: vi.fn(), buildNativeHistoryProbeCredentials: vi.fn(),
}))
vi.mock('../../../../apps/desktop/electron/shellPath', () => ({ loginShellEnvSnapshot: vi.fn(), refreshUserPath: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', () => ({ heldPlatformModelForSession: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/mcp/gugu-guide-tool', () => ({ setGuideLookPicture: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/page-picture-window', () => ({ PAGE_PICTURE_WINDOW_CALL: 'pagePicture', pagePicturesInWindow: vi.fn(() => ({ look: vi.fn() })) }))

/** The channel an account process's loader hands the App relay. */
function accountProcessChannel(): AppHostWindowChannel {
  vi.stubEnv('GUGU_SERVER_MODE', '1')
  let channel: AppHostWindowChannel | undefined
  const members: Record<string | symbol, unknown> = {
    setAppHostWindowChannel: (handed: AppHostWindowChannel) => { channel = handed },
  }
  const bridge = new Proxy(members, { get: (target, key) => key === 'then' ? undefined : target[key] ??= vi.fn() })
  adoptEmdashBridge({
    emdashBridgeModule: () => bridge,
    setEmdashBridge: vi.fn(),
    publishSessionHostLocale: vi.fn(),
    mainWindow: () => null,
    hostPresentationListeners: new Set(),
    fatalSessionpageBoot: (error: unknown) => { throw error },
  } as unknown as Parameters<typeof adoptEmdashBridge>[0])
  return channel!
}

describe('an App install asked from an account process', () => {
  afterEach(() => {
    setAppHostWindowChannel(null, { pushAppState: vi.fn(), pushContext: vi.fn() })
    vi.unstubAllEnvs()
  })

  it('is asked in the window of this computer, and its sheet closed there', async () => {
    const window = {
      requestExtensionInstallConsent: vi.fn(async () => ({ outcome: 'confirmed' })),
      closeExtensionInstallConsent: vi.fn(async () => {}),
      onHostWindowFullScreenChange: () => () => {},
      onHostWindowFocusChange: () => () => {},
      onHostPresentationChange: () => () => {},
    }
    setAppHostWindowChannel(window as unknown as AppHostWindowChannel, { pushAppState: vi.fn(), pushContext: vi.fn() })
    // The link carries JSON.
    callWindow.mockImplementation((method, params) => answerWith(rendererAnswers, method, JSON.parse(JSON.stringify(params)), 'account'))
    const channel = accountProcessChannel()
    const request = { requestId: 'ask-1', sourceDir: 'demo-app', manifestDigest: 'digest' } as Parameters<AppHostWindowChannel['requestExtensionInstallConsent']>[0]

    await expect(channel.requestExtensionInstallConsent(request, { raise: true })).resolves.toEqual({ outcome: 'confirmed' })
    expect(window.requestExtensionInstallConsent).toHaveBeenCalledWith(request, { raise: true })

    await channel.closeExtensionInstallConsent('ask-1')
    expect(window.closeExtensionInstallConsent).toHaveBeenCalledWith('ask-1')
  })
})
