import { writeBrowserClipboardImage } from '../../apps/desktop/src/platform/browserClipboard'

export function createCapacitorPlatformTestDouble() {
  return {
    kind: 'capacitor',
    subscribeAppForeground: () => () => {},
    subscribeHostCloudAnswers: () => () => {},
    // As on the phone and the web, a picture goes to the browser clipboard.
    writeClipboardImage: writeBrowserClipboardImage,
    capabilities: {
      directoryPicker: false,
      appVersion: false,
      appUpdates: false,
      agentRuntime: false,
      badge: false,
      clipboard: false,
      notifications: false,
      rendererCommandBridge: false,
      mobileApps: true,
      phoneDevice: true,
      readingZoomMemory: false,
    },
  }
}
