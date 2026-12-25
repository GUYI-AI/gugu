import fs from 'node:fs'
import path from 'node:path'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { CN_BUILD } from '@gugu/core/shared/region'
import { backendIdentity, ownPackageIdentity } from './server-package-environment.mts'

/**
 * 咕咕 server 的下载站根地址:install.sh、自动升级、桌面经 SSH 装,三处读同一个。
 * 一个 server 包只连构建它的那个后端(server-build.json),所以下载站跟着后端走:构建时 GUGU_SERVER_DOWNLOAD_BASE
 * 烘进产物(vite.config.mts,和库地址一起),没设就是正式站。自建后端的构建把它设成放自己 server 包的地方
 * (docs/guides/self-hosting.md)。运行时的同名环境变量仍可临时指到别处(本机起的静态服务)。
 * 装在那台机器上的 server 自己没有这个环境变量:install.sh 装时把指定的下载站记在
 * `<GUGU_SERVER_HOME>/download-base`,后台自动升级读它;没记就用 server 包自己烘的那个。
 */
const SERVER_DOWNLOAD_BASE_FILE = 'download-base'
export const OFFICIAL_SERVER_DOWNLOAD_BASE = 'https://download.gugu.nextmind.space/releases/server'
/** A China edition with no download site filled in asks a name that never resolves, ❌ the other edition's site. */
export const UNSET_SERVER_DOWNLOAD_BASE = 'https://server-download-not-set.invalid/releases/server'
declare const __GUGU_SERVER_DOWNLOAD_BASE__: string | undefined

/** The site this build's server packages are published on (baked with the backend; official when unset). */
export function builtServerDownloadBase(): string {
  const baked = typeof __GUGU_SERVER_DOWNLOAD_BASE__ === 'string' ? __GUGU_SERVER_DOWNLOAD_BASE__.trim() : ''
  return (baked || (CN_BUILD ? UNSET_SERVER_DOWNLOAD_BASE : OFFICIAL_SERVER_DOWNLOAD_BASE)).replace(/\/$/, '')
}

export function serverDownloadBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.GUGU_SERVER_DOWNLOAD_BASE?.trim() || recordedDownloadBase(env) || builtServerDownloadBase()).replace(/\/$/, '')
}

declare const __GUGU_OFFICIAL_SERVER_PACKAGES__: boolean | undefined

/** Use the current desktop backend for every installation, including a manual reinstall after a failed upgrade. */
export function serverInstallTarget() {
  const backend = backendIdentity(getSupabaseUrl())
  const downloadBase = backendIdentity(serverDownloadBase())
  const official = typeof __GUGU_OFFICIAL_SERVER_PACKAGES__ !== 'undefined' && __GUGU_OFFICIAL_SERVER_PACKAGES__
    && backend === ownPackageIdentity().backendUrl
  const none = downloadBase === UNSET_SERVER_DOWNLOAD_BASE || (downloadBase === OFFICIAL_SERVER_DOWNLOAD_BASE && !official)
  return { backend, downloadBase: none ? null : downloadBase }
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
