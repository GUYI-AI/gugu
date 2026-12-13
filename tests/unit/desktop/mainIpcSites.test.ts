import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { mainIpcSites } from '../../support/mainIpcSites'

const MAIN = fileURLToPath(new URL('../../../apps/desktop/electron/main.ts', import.meta.url))

// Functions that a block of main.ts's registrations has moved into, by the module that exports them (relative to
// main.ts). Their registrations are listed at the call site, so a pure extraction leaves the pinned list unchanged.
const EXTRACTED: Record<string, string> = {
  registerWindowChromeIpcHandlers: './window-chrome-ipc.ts',
  registerAccountSessionIpcHandlers: './account-session-ipc.ts',
  createShellChannelRegistry: './sessionpage-shell-ipc.ts',
  registerSessionpageShellIpcHandlers: './sessionpage-shell-ipc.ts',
  registerSessionpageAgentIpcHandlers: './sessionpage-shell-ipc.ts',
  registerHtmlPreviewAnnotationIpc: './sessionpage/html-preview-annotation-ipc.ts',
  registerAppServicesIpcHandlers: './app-services-ipc.ts',
  registerDeviceFreeCreditsHost: './device-free-credits-host.ts',
  registerWebImageHost: './web-image-host.ts',
  registerStickerTextIpc: './sticker-text-ipc.ts',
  installDesktopFileHost: './sessionpage/desktop-file-host.ts',
  registerTeamPaymentHost: './team-payment-host.ts',
  registerAuthLinkIpcHandlers: './app-services-ipc.ts',
  registerAgentCreationToolsIpc: './sessionpage/agent-creation-tools-ipc.ts',
  registerSessionpagePlatformIpcHandlers: './sessionpage-platform-ipc.ts',
  registerClipboardNotificationIpcHandlers: './sessionpage-platform-ipc.ts',
  registerDialogIpcHandlers: './sessionpage-platform-ipc.ts',
  installSshMachines: './ssh-machines-host.ts',
  startDesktop: './desktop-ready-stages.ts',
  prepareRenderer: './desktop-ready-stages.ts',
  'sessionpageReady.installSessionActions': './sessionpage-ready-stages.ts',
  'sessionpageReady.bootSessionHost': './sessionpage-ready-stages.ts',
}

describe('main.ts IPC registration sites', () => {
  it('pins every channel main.ts registers, in source order and with its enclosing context', () => {
    const sites = mainIpcSites(MAIN, EXTRACTED).map((site) => `${site.style} ${site.channel} @ ${site.context || '<module>'}`)
    expect(sites.length).toBeGreaterThan(50)
    expect(sites).toMatchSnapshot()
  })
})
