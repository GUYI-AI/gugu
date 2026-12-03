export function createCapacitorPlatformTestDouble() {
  return {
    kind: 'capacitor',
    subscribeAppForeground: () => () => {},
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
