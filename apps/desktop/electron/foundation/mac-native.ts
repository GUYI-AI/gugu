import { createRequire } from 'node:module'
import path from 'node:path'

/**
 * 原生组件在哪:Mac 打包后在 Resources/mac-native、开发时在仓库根的 mac-native/<arch>(scripts/build/build-mac-native.mjs)。
 * 别的平台没有。
 */
export function nativeComponentsDir(input: { platform?: NodeJS.Platform; isPackaged: boolean; resourcesPath: string; appPath: string }): string | null {
  if ((input.platform ?? process.platform) !== 'darwin') return null
  return input.isPackaged ? path.join(input.resourcesPath, 'mac-native') : path.join(input.appPath, 'mac-native', process.arch)
}

export function windowControlsPath(input: { isPackaged: boolean; getAppPath(): string }): string {
  const directory = nativeComponentsDir({ isPackaged: input.isPackaged, resourcesPath: process.resourcesPath, appPath: input.getAppPath() })
  if (!directory) throw new Error('Native window controls require macOS')
  return path.join(directory, 'window-controls.node')
}

/** window-controls.node, the addon for what Electron has no call for. */
export function windowControls<T>(app: { isPackaged: boolean; getAppPath(): string }): T {
  return createRequire(import.meta.url)(windowControlsPath(app)) as T
}
