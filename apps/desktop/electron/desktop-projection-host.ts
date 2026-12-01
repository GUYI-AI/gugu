import type { DeviceRuntimeHost, RuntimeAuthProvider } from '@gugu/core'
import { createLogger } from './lib/logger'
import { createProjectionDeviceRuntime } from './projection-device-runtime'
import { openProjectionDevicePipe } from './projection-device-transport'
import { createElectronRealtimeClient } from './supabase'

type EmdashBridge = typeof import('./sessionpage/emdash-main-bridge')

export function createDesktopProjectionHost({ desktopAuthProvider, getDeviceRuntimeHost, loadEmdashBridge }: {
  desktopAuthProvider: () => RuntimeAuthProvider
  getDeviceRuntimeHost: () => Pick<DeviceRuntimeHost, 'getRuntimeLease'> | null
  loadEmdashBridge: () => Pick<EmdashBridge, 'captureSessionpageProjectionViewer'> | null
}) {
  return createProjectionDeviceRuntime({
    auth: () => desktopAuthProvider().getAuth(), runtime: () => getDeviceRuntimeHost()?.getRuntimeLease() ?? null,
    resources: () => process.resourcesPath,
    capturePage: id => {
      const bridge = loadEmdashBridge()
      if (!bridge) throw new Error('任务页桥未加载，不能建立投影页面授权')
      return bridge.captureSessionpageProjectionViewer(id)
    },
    openPipe: (deviceId, asker, handlers, signal) => openProjectionDevicePipe({
      auth: () => desktopAuthProvider().getAuth(), createClient: createElectronRealtimeClient,
      report: error => createLogger('projection/device').warn({ error: String(error) }, 'Late projection pipe cleanup failed'),
    }, deviceId, asker, handlers, signal),
    report: error => createLogger('projection/device').warn({ error: String(error) }, 'Projection device cleanup failed'),
  })
}
