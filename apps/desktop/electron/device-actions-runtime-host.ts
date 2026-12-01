// Building this computer's device actions runtime, split out of main.ts: grants, Mac actions, the callee's send and
// receive, with the clipboard, notification, perf, image and screen hooks it is handed. main.ts keeps
// deviceActionsRuntime as a function declaration and its `let deviceActionsRuntimeInstance` cache: it returns the
// cached runtime itself and calls this only while there is none, so this runs once per process, on first use.
import { app, clipboard, desktopCapturer, screen, shell, systemPreferences } from 'electron'
import type { DeviceRuntimeHost } from '@gugu/core'
import { createDeviceActionsRuntime, nativeComponentsDir, type DeviceActionsRuntime } from './device-actions/runtime'
import { createScreenCapture } from './device-actions/screen-capture'
import { createLogger } from './lib/logger'
import { loadExtensionNotifications } from './sessionpage/host-api/app-host'
import { rendererScaleImage } from './imagePreview'
import { captureReading, currentReading, historyReading } from './sessionpage/host-api/resources'

/** What the body reads and writes in main.ts. The cache let stays declared there, so its other readers see it as before. */
export interface DeviceActionsRuntimeHostDeps {
  /** main.ts `const localDeviceId`, declared after deviceActionsRuntime: a thunk, read each time the device id is asked for. */
  localDeviceId: () => Promise<string | null>
  /** main.ts `let deviceRuntimeHost`: read each time the grants change. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  /** main.ts `const SERVER_MODE`. */
  SERVER_MODE: boolean
  /** main.ts `let deviceActionsRuntimeInstance`: written the moment the runtime is built, after its grants listener. */
  setDeviceActionsRuntimeInstance: (runtime: DeviceActionsRuntime) => void
}

export function buildDeviceActionsRuntime(deps: DeviceActionsRuntimeHostDeps): DeviceActionsRuntime {
  const { localDeviceId, deviceRuntimeHost, SERVER_MODE, setDeviceActionsRuntimeInstance } = deps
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
        const { showDeviceNotification } = await loadExtensionNotifications()
        return showDeviceNotification(...args)
      },
      openExternal: (url) => shell.openExternal(url),
      trashItem: (target) => shell.trashItem(target),
      perf: {
        snapshot: () => currentReading(),
        history: (since, until) => historyReading(since, until),
        capture: (seconds) => captureReading(seconds),
      },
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
  runtime.onGrantsChanged(() => { void deviceRuntimeHost()?.notifyHostInfoChanged() })
  setDeviceActionsRuntimeInstance(runtime)
  return runtime
}
