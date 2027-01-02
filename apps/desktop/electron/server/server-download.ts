import fs from 'node:fs'
import path from 'node:path'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { backend, builtBackend, otherBackend } from '@gugu/core/cloud/backend'
import { backendIdentity, ownPackageIdentity } from './server-package-environment.mts'

/**
 * 咕咕 server 的下载站根地址:install.sh、自动升级、桌面经 SSH 装,三处读同一个。
 * 一个 server 包连构建它的那个后端(server-build.json),桌面连自己的服务器时连那台(安装时记下)。下载站:构建时 GUGU_SERVER_DOWNLOAD_BASE
 * 烘进产物(vite.config.mts,和库地址一起),没设就是正式站。自建后端的构建把它设成放自己 server 包的地方
 * (docs/guides/self-hosting.md)。运行时的同名环境变量仍可临时指到别处(本机起的静态服务)。
 * 装在那台机器上的 server 自己没有这个环境变量:install.sh 装时把指定的下载站记在
 * `<GUGU_SERVER_HOME>/download-base`,后台自动升级读它;没记就用 server 包自己烘的那个。
 */
const SERVER_DOWNLOAD_BASE_FILE = 'download-base'
export const OFFICIAL_SERVER_DOWNLOAD_BASE = 'https://download.gugu.nextmind.space/releases/server'

export function serverDownloadBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.GUGU_SERVER_DOWNLOAD_BASE?.trim() || recordedDownloadBase(env) || backend().serverDownload || OFFICIAL_SERVER_DOWNLOAD_BASE).replace(/\/$/, '')
}

/** Use the current desktop backend for every installation, including a manual reinstall after a failed upgrade. */
export function serverInstallTarget() {
  const backendUrl = backendIdentity(getSupabaseUrl())
  const downloadBase = backendIdentity(serverDownloadBase())
  // Connected to a person's own server, the installed server is told which one: its address and public key. Where
  // packages and the relay are is not recorded with it.
  const own = otherBackend()
  const server = own ? { url: own.url, anonKey: own.anonKey, ...(own.site ? { site: own.site } : {}) } : undefined
  // Otherwise the official packages serve the backend the build names them for, and no other.
  const record = builtBackend()
  const official = record.serverDownload === OFFICIAL_SERVER_DOWNLOAD_BASE && backendUrl === ownPackageIdentity().backendUrl
  return {
    backend: backendUrl,
    downloadBase: downloadBase === OFFICIAL_SERVER_DOWNLOAD_BASE && !official && !server ? null : downloadBase,
    ...(server ? { server } : {}),
  }
}

function recordedDownloadBase(env: NodeJS.ProcessEnv): string | null {
  const home = env.GUGU_SERVER_HOME?.trim()
  if (!home) return null
  try {
    const text = fs.readFileSync(path.join(home, SERVER_DOWNLOAD_BASE_FILE), 'utf8').trim()
    return /^https?:\/\/\S+$/.test(text) ? text : null
  } catch {
    return null
  }
}
