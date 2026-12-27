/**
 * 应用自更新的接线:发现新版 → 静默下载 → 下好 → 用户按下安装。
 *
 * 从 main.ts 挪出来,是为了能拿一个假的 updater 测**接线**本身:哪个失败该落到哪里,只有把事件和
 * Promise 摆在一起才看得出来(复核 113 delta 3)。状态值、文案、dmg 半自动那条路仍在 main.ts,经 deps 注入。
 *
 * 两种失败,分界就是现成的 Promise,❌ 另立一个状态去分:
 * - **下载失败**只在 `downloadUpdate()` 被拒时结清(`settleDownloadFailure`):是不是用户要的这次下载、
 *   「下好就装」作不作废,都在这里定。同一次失败 electron-updater 还会先发一条 'error' 事件 —— 那时状态还是
 *   downloading,'error' 一律不碰下载中的状态。
 * - A failed check leaves the download alone. Installation needs a successful check
 *   that still offers the package, including after a replacement download.
 */
import { basename } from 'node:path'
import type { UpdateQuit } from './update-quit'

export interface UpdateInfoLike {
  version?: string
  files?: UpdateFile[]
}

export type UpdateStatus =
  | 'idle'
  | 'available'
  | 'downloading'
  | 'not-available'
  | 'downloaded'
  | 'downloaded-manual'
  | 'installing'
  | 'disabled'
  | 'error'

export interface UpdateStatusPayload {
  success: boolean
  status: UpdateStatus
  updateInfo: unknown | null
  messageKey?: string
  message?: string
  /** 只给 `downloading` 用:0–100;还没有第一条进度时不带。 */
  percent?: number
}

/** electron-updater 的 autoUpdater 用到的那几样。 */
interface DownloadedInfo extends UpdateInfoLike { downloadedFile: string }
type UpdateFile = { url: string; sha512?: string }
type Staged = { version: string; file: UpdateFile }
type Download = { target: UpdateInfoLike; completed?: DownloadedInfo }

interface UpdaterLike {
  onUpdateAvailable: (listener: (info: UpdateInfoLike) => void) => void
  onUpdateNotAvailable: (listener: (info: UpdateInfoLike) => void) => void
  onDownloadProgress: (listener: (progress: { percent: number }) => void) => void
  onUpdateDownloaded: (listener: (info: DownloadedInfo) => void) => void
  onError: (listener: (error: Error) => void) => void
  checkForUpdates: () => Promise<{ isUpdateAvailable: boolean; updateInfo: UpdateInfoLike } | null>
  downloadUpdate: () => Promise<unknown>
}

interface UpdateFlowDeps {
  updater: UpdaterLike
  /** 这个包追不追更新(updaterPolicy.enabled)。 */
  enabled: boolean
  /** The host's current snapshot, including downloads started while a confirmation is open. */
  getState: () => UpdateStatusPayload
  emit: (payload: UpdateStatusPayload, withdrawStaged?: boolean) => void
  /** 下好了:界面那边的「可以装了」推送。 */
  onReady: () => void
  /** @@@2177 通道闸:这条不能当更新目标。 */
  rejectTarget: (info: unknown) => boolean
  /** What "nothing to update to" says about the feed's newest release: current, or held back by the server. */
  nothingNewerKey: (info: UpdateInfoLike) => string
  /** @@@663 mac ad-hoc 存量包的 dmg 半自动路径:用不用、怎么起(它自己报进度与结果)。 */
  dmg: { applies: (info: UpdateInfoLike | null) => boolean; start: () => void }
  updateQuit: Pick<UpdateQuit, 'installAfterDownload' | 'downloaded' | 'downloadFailed'>
  /** The sessions a restart would interrupt. */
  busyAgents: () => Promise<number | null>
  confirmInterrupt: (count: number | null) => Promise<boolean>
  logInfo: (message: string, detail?: Record<string, unknown>) => void
  logWarn: (message: string, detail?: Record<string, unknown>) => void
}

interface UpdateFlow {
  /** feed 上最新查到的那一条(dmg 路径要它的 files/version)。 */
  readonly lastUpdateInfo: UpdateInfoLike | null
  markDownloading: (percent?: number) => void
  /** 用户点「更新」,或静默下载。 */
  download: () => Promise<void>
  /** 用户按「重启更新」。 */
  install: () => Promise<void>
}

const versionOf = (info: UpdateInfoLike | null): string | null =>
  typeof info?.version === 'string' ? info.version : null
const versionPayload = (version: string | null) => version === null ? null : { version }

function hasDigest(file: UpdateFile): boolean {
  return !!file.url && typeof file.sha512 === 'string' && file.sha512.trim().length > 0
}

// AppUpdater sets downloadedFile from the file selected by the platform
// provider. Other architectures, file order and companion DMGs are irrelevant.
export function offersPackage(info: UpdateInfoLike | null, staged: Staged | null): boolean {
  if (!staged || !hasDigest(staged.file) || staged.version !== info?.version) return false
  const matches = info.files?.filter(f => f.url === staged.file.url)
  return matches?.length === 1 && matches[0]?.sha512 === staged.file.sha512
}

export function createUpdateFlow(deps: UpdateFlowDeps): UpdateFlow {
  // @@@663 update-available 时暂存,mac dmg 路径下载要用它的 files/version(autoUpdater 不吐完整 URL)
  let lastUpdateInfo: UpdateInfoLike | null = null
  // The active promise owns its completion event until electron-updater releases the download.
  let activeDownload: Download | null = null
  let retryQueryActive = false
  let staged: Staged | null = null
  // null is consent without a count; undefined means no install is waiting on a download.
  let acceptedBusyCount: number | null | undefined
  let installFlight: Promise<void> | null = null

  // 「正在下」是状态源上的一个值(带 percent),❌ 另发一条进度事件:界面上「下载中」只有这一个来源。
  // 原先静默下载时进度被整段吞掉、状态停在 idle,用户点「检查更新」只得到「发现新版本」,
  // 198MB 在后台下了 7 分钟界面上什么都没有(owner 10-08 实测)。横幅照旧不为用户没要求的下载
  // 弹出来(@@@5576)—— 那由横幅自己判断,❌ 靠在这里瞒。
  function markDownloading(percent?: number): void {
    deps.emit({
      success: true,
      status: 'downloading',
      updateInfo: versionPayload(versionOf(lastUpdateInfo)),
      ...(percent === undefined ? {} : { percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0 }),
    })
  }

  function settleDownloadFailure(error: unknown, silent: boolean): void {
    // A withdrawal may already have cleared the previous download.
    if (deps.getState().status !== 'downloading') return
    const message = error instanceof Error ? error.message : String(error)
    // 按过「重启更新」之后的那次下载是用户要的:照实报错(横幅出「更新失败 + 重试」),
    // 「下好就装」随之作废 —— 以后某次静默下载下好时 ❌ 突然退出去装(装不装由用户定)。
    const quitPending = deps.updateQuit.downloadFailed()
    const userAsked = acceptedBusyCount !== undefined || installFlight !== null || quitPending
    acceptedBusyCount = undefined
    const silentFailure = silent && !userAsked
    // @@@5576 静默下载失败:用户从没按过任何键,弹一个错给他是无端打扰;但也**不能就这么算了** ——
    // 退回「发现新版本 [更新]」,他点一次就走手动路径,那条路失败会明明白白报错。失败本身记 warn 留痕。
    if (silentFailure && lastUpdateInfo) {
      deps.logWarn(`silent download failed, falling back to user-initiated: ${message}`, { err: message })
      deps.emit({ success: true, status: 'available', updateInfo: lastUpdateInfo, messageKey: 'about.updateAvailable' })
      return
    }
    deps.emit({ success: false, status: 'error', updateInfo: null, message })
  }

  function download(silent = false): void {
    if (!lastUpdateInfo || activeDownload) return
    staged = null
    markDownloading()
    if (deps.dmg.applies(lastUpdateInfo)) {
      deps.dmg.start()
      return
    }
    const request: Download = { target: lastUpdateInfo }
    activeDownload = request
    void downloadPackage(request, silent)
  }

  async function requestDownload(): Promise<void> {
    if (activeDownload || retryQueryActive) return
    if (lastUpdateInfo && deps.getState().status !== 'error') return download()
    // AppUpdater emits update-available before the check resolves. Capture the
    // user's intent there, so it survives even a much later transfer failure.
    retryQueryActive = true
    try {
      await deps.updater.checkForUpdates()
    } finally {
      retryQueryActive = false
    }
  }

  async function downloadPackage(request: Download, silent: boolean): Promise<void> {
    // AppUpdater reuses its promise until its own finally, including during
    // update-downloaded. Do not start a replacement inside that event.
    let failure: { error: unknown } | undefined
    try {
      await deps.updater.downloadUpdate()
    } catch (error) {
      failure = { error }
    } finally {
      activeDownload = null
    }
    if (!lastUpdateInfo) return
    if (failure) {
      if (request.target.version !== lastUpdateInfo.version) {
        acceptedBusyCount = undefined
        startOfferedDownload(silent)
      } else {
        settleDownloadFailure(failure.error, silent)
      }
      return
    }
    const completed = request.completed
    const fileName = completed?.downloadedFile && basename(completed.downloadedFile)
    const files = completed?.files?.filter(f => f.url === fileName)
    if (!completed?.version || files?.length !== 1 || !files[0] || !hasDigest(files[0])) {
      rejectUnverifiable()
      return
    }
    const candidate = { version: completed.version, file: files[0] }
    if (!offersPackage(lastUpdateInfo, candidate)) {
      acceptedBusyCount = undefined
      startOfferedDownload(silent)
      return
    }
    staged = candidate
    markDownloaded(candidate.version)
  }

  // ❌ 不覆盖 dmg 半自动路径:那条路下完会 shell.openPath 弹出 Finder 窗口要求拖装,静默触发它等于
  // 在用户没按任何键的时候突然弹个窗。存量 ad-hoc 老包因此维持原样(发现新版→提示→用户点了才下)。
  // 返回 true 表示已接管本次 update-available,调用方不要再发 'available'。
  function startOfferedDownload(silent: boolean): boolean {
    if (!deps.enabled) return false
    if (silent && deps.dmg.applies(lastUpdateInfo)) {
      deps.logInfo('silent download skipped: dmg path needs the user to drag-install')
      return false
    }
    // 周期 check 每 30 分钟一轮,而一个两百多 MB 的包在慢网上下得比这久 —— 没有这道闸,第二轮
    // update-available 会把同一个包再下一遍。
    if (activeDownload) {
      deps.logInfo('download already in flight; ignoring this update-available')
      return true
    }
    // 下好了但用户还没点「重启更新」:界面已经停在 ready,下一轮 check 不该再下一次同一个版本。
    const version = versionOf(lastUpdateInfo)
    if (offersPackage(lastUpdateInfo, staged)) {
      deps.logInfo(`update ${version} already downloaded; waiting for the user to restart`)
      return true
    }
    if (silent) deps.logInfo('downloading update in the background')
    download(silent)
    return true
  }

  function withdraw(status: UpdateStatusPayload): void {
    lastUpdateInfo = null
    staged = null
    acceptedBusyCount = undefined
    deps.emit(status, true)
  }

  function rejectUnverifiable(): void {
    const message = 'Cannot verify the selected update file and SHA-512 digest'
    deps.logWarn(message)
    withdraw({ success: false, status: 'error', updateInfo: null, message })
  }

  function markNotAvailable(info: UpdateInfoLike): void {
    withdraw({ success: true, status: 'not-available', updateInfo: info, messageKey: deps.nothingNewerKey(info) })
  }

  deps.updater.onDownloadProgress((progress) => { if (lastUpdateInfo) markDownloading(progress.percent) })
  deps.updater.onUpdateAvailable((info) => {
    if (deps.rejectTarget(info)) return markNotAvailable(info)
    if (!info.version || !info.files?.some(hasDigest) ||
      info.files.some(f => f.url === staged?.file.url && !hasDigest(f))) return rejectUnverifiable()
    lastUpdateInfo = info
    // @@@5576 静默路径不发 'available':发了界面就会弹「发现新版本 [更新]」,然后自己变成下载中 ——
    // 用户看见一个不用点的按钮,那不是「后台把它下好」,是把准备工作演给他看。
    if (startOfferedDownload(!retryQueryActive)) return
    deps.emit({ success: true, status: 'available', updateInfo: info, messageKey: 'about.updateAvailable' })
  })

  deps.updater.onUpdateNotAvailable(markNotAvailable)
  deps.updater.onUpdateDownloaded(info => {
    if (activeDownload) activeDownload.completed = info
  })

  function markDownloaded(version: string): void {
    deps.emit({
      success: true,
      status: 'downloaded',
      // @@@5837 带上版本号:状态源要说得出等着装的是**哪一版**。
      updateInfo: { version },
      messageKey: 'about.updateDownloaded',
    })
    deps.onReady()
    if (acceptedBusyCount !== undefined) {
      const accepted = acceptedBusyCount
      acceptedBusyCount = undefined
      installFlight = checkAndInstall(accepted).catch((error: unknown) => {
        deps.logWarn('[updater] restart confirmation failed; update remains ready', { error: String(error) })
      }).finally(() => { installFlight = null })
    }
  }

  deps.updater.onError((error) => {
    // 正在下载时来的 'error' 要么属于这次下载(它的失败由 downloadUpdate 被拒那一处结清),要么是一次
    // 周期检查失败 —— 两种都 ❌ 碰下载与安装的状态。
    if (activeDownload || deps.getState().status === 'downloading') return
    deps.emit({ success: false, status: 'error', updateInfo: null, message: error.message })
  })

  async function readBusyAgents(): Promise<number | null> {
    try {
      return await deps.busyAgents()
    } catch (error) {
      deps.logWarn('[updater] activity unavailable; asking before restart without a count', { error: String(error) })
      return null
    }
  }

  // This is the only path to quitAndInstall. A successful query can say
  // "no update", and electron-updater still holds the previous installer then.
  async function checkAndInstall(accepted: number | null): Promise<void> {
    let result
    try {
      result = await deps.updater.checkForUpdates()
    } catch (error) {
      deps.logWarn('[updater] cannot confirm the staged update; restart deferred', { error: String(error) })
      deps.emit(deps.getState())
      return
    }
    if (!result?.isUpdateAvailable || !lastUpdateInfo) return
    if (deps.getState().status === 'downloading') {
      acceptedBusyCount = accepted
      return
    }
    if (!offersPackage(result.updateInfo, staged) || !offersPackage(lastUpdateInfo, staged)) return rejectUnverifiable()
    const current = await readBusyAgents()
    if (accepted !== null && (current === null || current > accepted)) {
      if (await deps.confirmInterrupt(current)) return checkAndInstall(current)
      deps.emit(deps.getState())
      return
    }
    deps.updateQuit.installAfterDownload()
    deps.updateQuit.downloaded({ version: result.updateInfo.version })
  }

  async function requestInstall(): Promise<void> {
    const accepted = await readBusyAgents()
    if ((accepted === null || accepted > 0) && !await deps.confirmInterrupt(accepted)) {
      deps.emit(deps.getState())
      return
    }
    await checkAndInstall(accepted)
  }

  function install(): Promise<void> {
    if (installFlight) return installFlight
    if (acceptedBusyCount !== undefined) return Promise.resolve()
    installFlight = requestInstall().finally(() => { installFlight = null })
    return installFlight
  }

  return {
    get lastUpdateInfo() {
      return lastUpdateInfo
    },
    markDownloading,
    download: requestDownload,
    install,
  }
}
