import { app, clipboard, desktopCapturer, screen, shell, systemPreferences } from 'electron'
import type { DeviceRuntimeHost } from '@gugu/core'
import { createDeviceActionsRuntime, nativeComponentsDir, type DeviceActionsRuntime } from './device-actions/runtime'
import { createScreenCapture } from './device-actions/screen-capture'
import { createLogger } from './lib/logger'
import { loadAppNotifications } from './sessionpage/host-api/app-host'
import { rendererScaleImage } from './imagePreview'
import { resourceReadings } from './sessionpage/host-api/resources'

interface DeviceActionsRuntimeHostDeps {
  /** main.ts `const localDeviceId`, declared after deviceActionsRuntime: a thunk, read each time the device id is asked for. */
  localDeviceId: () => Promise<string | null>
  /** main.ts `let deviceRuntimeHost`: read each time the grants change. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  /** main.ts `const SERVER_MODE`. */
  SERVER_MODE: boolean
}

/** Build on demand. Resource monitoring and shutdown only read the existing instance. */
export function createDeviceActionsRuntimeHost(deps: DeviceActionsRuntimeHostDeps) {
  let instance: DeviceActionsRuntime | null = null
  return {
    deviceActionsRuntime: () => instance ??= buildDeviceActionsRuntime(deps),
    deviceActionsRuntimeInstance: () => instance,
  }
}

function buildDeviceActionsRuntime(deps: DeviceActionsRuntimeHostDeps): DeviceActionsRuntime {
  const { localDeviceId, deviceRuntimeHost, SERVER_MODE } = deps
  const log = createLogger('device-actions')
  const runtime = createDeviceActionsRuntime({
    deviceId: async () => { const id = await localDeviceId(); if (!id) throw new Error("Local device identity is unavailable"); return id },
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
      // 截主屏一张,长边缩到 maxEdge(模型看图的甜区);macOS 上要「屏幕录制」权限,只读真实状态、不向系统要。
      captureScreen: createScreenCapture({
        platform: process.platform,
        primaryDisplay: () => screen.getPrimaryDisplay(),
        displayCount: () => screen.getAllDisplays().length,
        screenAccess: () => systemPreferences.getMediaAccessStatus('screen'),
        sources: options => desktopCapturer.getSources(options),
      }),
    },
    nativeDir: nativeComponentsDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
    isPackaged: app.isPackaged,
    serverMode: SERVER_MODE,
    openSystemSettings: (url) => shell.openExternal(url),
    log,
  })
  // #7199 Advertise grants as soon as they change, so callers do not wait for the next 30-second heartbeat.
  runtime.onGrantsChanged(() => { void deviceRuntimeHost()?.notifyHostInfoChanged() })
  return runtime
}
