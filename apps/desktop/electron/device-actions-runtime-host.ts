import { app, clipboard, shell } from 'electron'
import type { DeviceRuntimeHost } from '@gugu/core'
import { deviceKind } from '../shared/device-kind'
import { createAccountDeviceActionsRuntime, createDeviceActionsRuntime, nativeComponentsDir, type DeviceActionsRuntime, type WindowDeviceActionsRuntime } from './device-actions/runtime'
import { DEVICE_ACTIONS_WINDOW_CALL } from './device-actions/window-actions'
import { callWindow, onWindowAttached } from './server/window-calls'
import { createLogger } from './lib/logger'
import { loadAppNotifications } from './sessionpage/host-api/app-host'
import { rendererScaleImage } from './imagePreview'
import { resourceReadings } from './sessionpage/host-api/resources'

/** Read the device ID on demand and the current host when what this computer can do changes. */
interface DeviceActionsRuntimeHostDeps {
  localDeviceId: () => Promise<string | null>
  deviceRuntimeHost: () => DeviceRuntimeHost | null
}

/** Build on demand. Resource monitoring and shutdown only read the existing instance. */
export function createDeviceActionsRuntimeHost(deps: DeviceActionsRuntimeHostDeps) {
  // An account process of the desktop is not a server: its computer has a clipboard and a screen, and the window has them.
  const inWindow = !(process.env.GUGU_SERVER_MODE === '1' && deviceKind() === 'desktop')
  let window: WindowDeviceActionsRuntime | null = null
  let account: DeviceActionsRuntime | null = null
  const windowDeviceActions = () => window ??= announced(deps, buildDeviceActionsRuntime(deps))
  return {
    deviceActionsRuntime: (): DeviceActionsRuntime => inWindow ? windowDeviceActions() : account ??= announced(deps, buildAccountRuntime(deps)),
    /** Only where the window is (Settings → Device control, and what its account processes ask). */
    windowDeviceActions,
    deviceActionsRuntimeInstance: (): DeviceActionsRuntime | null => window ?? account,
  }
}

/** The device row says what changed at once: callers do not wait for the next 30-second heartbeat (#7199). */
function announced<T extends DeviceActionsRuntime>(deps: DeviceActionsRuntimeHostDeps, runtime: T): T {
  runtime.onCapabilityChanged(() => { void deps.deviceRuntimeHost()?.notifyHostInfoChanged() })
  return runtime
}

/** What both kinds of runtime are told about this process. */
const common = ({ localDeviceId }: DeviceActionsRuntimeHostDeps) => ({
  deviceId: async () => { const id = await localDeviceId(); if (!id) throw new Error("Local device identity is unavailable"); return id },
  nativeDir: nativeComponentsDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
  isPackaged: app.isPackaged,
  log: createLogger('device-actions'),
})

function buildAccountRuntime(deps: DeviceActionsRuntimeHostDeps): DeviceActionsRuntime {
  return createAccountDeviceActionsRuntime({
    ...common(deps),
    call: (question) => callWindow(DEVICE_ACTIONS_WINDOW_CALL, question),
    onAttached: onWindowAttached,
  })
}

function buildDeviceActionsRuntime(deps: DeviceActionsRuntimeHostDeps): WindowDeviceActionsRuntime {
  return createDeviceActionsRuntime({
    ...common(deps),
    userData: app.getPath('userData'),
    deps: {
      clipboardRead: async () => await clipboard.readText(),
      // @@@electron44-clipboard (#4394) — electron 44 起 clipboard.writeText 返回 Promise。
      clipboardWrite: async (text) => { await clipboard.writeText(text) },
      // electron 44 的剪贴板是 W3C 那套:read() 拿 ClipboardItem,图片在 image/png 那一项里。
      clipboardReadImage: async () => {
        for (const item of await clipboard.read()) {
          if (!item.types.includes('image/png')) continue
          const blob = (await item.getType('image/png')) as Blob
          const png = Buffer.from(await blob.arrayBuffer())
          // A PNG's size is in its header (IHDR: width and height at bytes 16 and 20); decoding the whole image only to read it stops main.
          return { mimeType: 'image/png', data: png.toString('base64'), width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
        }
        return null
      },
      notify: async (...args) => {
        const { showDeviceNotification } = await loadAppNotifications()
        return showDeviceNotification(...args)
      },
      openExternal: (url) => shell.openExternal(url),
      trashItem: (target) => shell.trashItem(target),
      perf: resourceReadings,
      shrinkImage: async (image, { maxEdge, quality }) => {
        const small = await rendererScaleImage(Buffer.from(image.data, 'base64'), image.mimeType, { fit: 'edge', max: maxEdge, type: 'image/jpeg', quality: quality / 100 })
        return { mimeType: small.type, data: Buffer.from(small.bytes).toString('base64'), width: small.width, height: small.height }
      },
    },
    serverMode: deviceKind() === 'server',
    openSystemSettings: (url) => shell.openExternal(url),
  })
}
