// The desktop auto-updater, split out of main.ts: electron-updater's switches and feed, the update state the window
// reads, the checks, the downloads and the install. main.ts calls configureAutoUpdater and createUpdateHost exactly
// where this code used to stand, so every switch, listener and log line still happens at the same point of its load.
import {
  app,
  // @@@5747 Electron 自带的那个 autoUpdater(Squirrel 的直接封装),与 electron-updater 的同名导出
  // 不是一个东西。停机跑完之后要的正是它:它才会走 Squirrel 的「装完并重新打开」。
  autoUpdater as nativeAutoUpdater,
  shell,
  type BrowserWindow,
} from 'electron'
import { autoUpdater } from 'electron-updater'
import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { createLogger } from './lib/logger'
import { purgeStaleUpdaterCache, updaterCacheBaseDir } from './updaterCache'
import { installerFailureLogPath, reportInstallerFailures } from './installer-failure-log'
import { detectLocalSigning, downloadDmg, pickMacDmgFile, shouldUseDmgPath } from './macDmgUpdater'
import type { LocalSigning } from './macDmgUpdater'
import {
  resolveUpdateChannel,
  updateFeedOptions,
  updateFeedUrl,
} from './updateFeeds'
import {
  parseBuildDistribution,
  resolveUpdaterPolicy,
  shouldRejectUpdateTarget,
} from '../shared/update-policy'
import { createUpdateState, type VersionedUpdateState } from '../shared/update-state'
import { createSquirrelHandoff, createUpdateQuit } from './update-quit'
import { createUpdateFlow, offersPackage } from './update-flow'
import { createUpdateChecks } from './update-check'
import { createClientLimit } from './update-limit'
import { readMaxClientVersion } from '@gugu/core/cloud/optionalServices'
import { egress } from '@gugu/core/shared/egress'
import { MAIN_UI_EVENTS } from '../shared/main-ui-events'
import type { EventDefinition } from '../src/session/shared/lib/ipc/events'
import { hostCopy } from './host-locale-store'
import { hostText, interruptCopy } from '../shared/host-localization'
import { confirmInterrupt } from './confirm-interrupt'
import { dataPath } from '@gugu/core/local/state/localData'

type UpdateCheckResult = {
  success: boolean
  // downloaded-manual = mac dmg 半自动路径(#663):安装包已下载并打开,等用户拖装,无 quitAndInstall
  // idle = 这个进程还没查过 —— 只作为状态源的初值出现,不由任何一次检查产生。
  status: 'idle' | 'available' | 'downloading' | 'not-available' | 'downloaded' | 'downloaded-manual' | 'installing' | 'disabled' | 'error'
  updateInfo: unknown | null
  /** 只给 `downloading` 用:0–100;还没有第一条进度时不带。 */
  percent?: number
  /**
   * 渲染层拿来查词表的 key。⚠️ 这里**不放成品文案** —— 主进程没有界面语言这个概念
   * (用户随时可切),发成品串等于用打包时的语言钉死运行时的界面,英文壳下就漏中文
   * (owner 2026-09-05 实测的正是这一类)。文案在 `i18n/locales/<locale>/settings.ts` 的 `about.*` 段。
   */
  messageKey?: string
  /** 只给 `error` 用:updater 吐的原始报错,不是产品文案,不进词表。 */
  message?: string
}

/**
 * The updater's switches, its feed and the start-up housekeeping. Called once, at module load of main.ts;
 * `tier` is the build-time __GUGU_TIER__.
 */
export function configureAutoUpdater(deps: { tier: string }) {
  // @@@5576 更新方式(product spec,owner 2026-09-13 改的是「下载」这一步):
  //   下载静默、安装仍归用户 —— 发现新版后台把包下好,界面出「重启更新」,用户点一下才装。
  // autoDownload 依然是 false:它由库在 update-available 后立刻触发,而「这台机器能不能走原生
  // Squirrel」要等拿到 feed 的 files 才判得出(见 maybeAutoDownload)。策略握在我们自己手里,
  // 不交给这个开关。
  // autoInstallOnAppQuit 也仍是 false:那是「退出时偷偷装」,owner 这次没有改这一条,安装动作
  // 必须由用户按下「重启更新」发起。
  autoUpdater.autoDownload = false
  // The Windows ZIP installer ships without blockmaps; download the full verified installer.
  if (process.platform === 'win32') autoUpdater.disableDifferentialDownload = true
  autoUpdater.autoInstallOnAppQuit = false
  // @@@5747 装完必须自己起来 —— 这是「按一次就完事」的后半截。库的默认值就是 true,但原来有**第二套**
  // 更新子系统(会话页那套,#5747 已删)也在设它,两处同时拨同一个单例的开关,谁最后跑谁说了算。
  // 显式写在这里:这一条属于产品承诺,不能靠默认值、更不能靠另一个模块的副作用。
  autoUpdater.autoRunAppAfterInstall = true

  // @@@5747 启动时清掉过期的 pending 和弃用的预解压目录,
  // 差分下载的底留着(updaterCache.ts @@@diff-base):装完常驻一份 —— Windows ≈200MB、mac ≈172MB;
  // 下好待装那段时间是底 + pending 两份。
  // 取的是 electron-updater 自己那套路径规则:baseCachePath + app-update.yml 里的 updaterCacheDirName。
  // best-effort:读不到配置、删不掉,都只记一行,❌ 不挡启动。
  function purgeUpdaterCacheOnce(): void {
    if (!app.isPackaged) return
    try {
      const configPath = join(process.resourcesPath, 'app-update.yml')
      if (!existsSync(configPath)) return
      const dirName = /^updaterCacheDirName:\s*(\S+)\s*$/m.exec(readFileSync(configPath, 'utf8'))?.[1]
      if (!dirName) return
      purgeStaleUpdaterCache({
        cacheDir: join(updaterCacheBaseDir(), dirName),
        runningVersion: app.getVersion(),
        log: (message, meta) => updaterLogger.info(meta, message),
      })
    } catch (error) {
      updaterLogger.warn({ error: String(error) }, '[updater] 清更新缓存时出错(不影响启动)')
    }
  }

  // @@@install-failure-log — 上一次安装/更新若在 Windows 事务安装器里失败,原因只在 NSIS「显示细节」里一闪而过;
  // 安装器把它追加进 %LOCALAPPDATA%\gugu\installer\<exe>.log,这里在启动时把还没报过的条目原样记进应用日志。
  function reportInstallerFailuresOnce(): void {
    if (!app.isPackaged || process.platform !== 'win32' || !process.env.LOCALAPPDATA) return
    try {
      const count = reportInstallerFailures({
        logPath: installerFailureLogPath(process.env.LOCALAPPDATA, process.execPath),
        seenPath: dataPath(app.getPath('userData'), 'installer-failures-reported'),
        report: (entry) => updaterLogger.error({ entry }, '[updater] 上一次 Windows 安装没有完成(安装器记录)'),
      })
      if (count) updaterLogger.warn({ count }, '[updater] 已记下安装器留下的失败记录')
    } catch (error) {
      updaterLogger.warn({ error: String(error) }, '[updater] 读安装器失败记录时出错(不影响启动)')
    }
  }

  // @@@5576 本地包的签名身份:决定 mac 能不能走 Squirrel 原生静默路径(ad-hoc 老包不能,见
  // macDmgUpdater.ts)。探测要 spawn 一次 codesign,所以惰性求值 + 只算一次;非 mac 无此概念。
  let cachedLocalSigning: LocalSigning | null = null
  function localSigning(): LocalSigning {
    if (process.platform !== 'darwin') return 'developer-id'
    if (cachedLocalSigning === null) {
      cachedLocalSigning = detectLocalSigning(macAppBundlePath())
      updaterLogger.info({ localSigning: cachedLocalSigning }, `local signing: ${cachedLocalSigning}`)
    }
    return cachedLocalSigning
  }

  /** exe 在 <bundle>/Contents/MacOS/<name>;回溯三段拿 .app 本体,拿不到就退回 exe(codesign 同样认)。 */
  function macAppBundlePath(): string {
    const exe = app.getPath('exe')
    const marker = '/Contents/MacOS/'
    const at = exe.lastIndexOf(marker)
    return at > 0 ? exe.slice(0, at) : exe
  }

  const updaterLogger = createLogger('updater')
  // @@@5737 这个包跟哪条通道,由它自己的 tier 决定 —— 正式版追正式版,Beta 追 Beta,验收包谁也不追。
  const updateChannel = resolveUpdateChannel(deps.tier)
  const updateFeed = updateFeedUrl(updateChannel)
  const updateFeedConfig = updateFeedOptions(updateChannel, process.platform)

  return {
    updaterLogger,
    updateChannel,
    updateFeed,
    updateFeedConfig,
    purgeUpdaterCacheOnce,
    reportInstallerFailuresOnce,
    localSigning,
  }
}

type AutoUpdaterSetup = ReturnType<typeof configureAutoUpdater>

interface UpdateHostDeps {
  /** What configureAutoUpdater returned. */
  setup: AutoUpdaterSetup
  /** The build-time __GUGU_BUILD_DISTRIBUTION__. */
  buildDistribution: string
  isTestMode: boolean
  /** Read when a dialog needs a parent, not when the host is created. */
  mainWindow: () => BrowserWindow | null
  focusMainWindow: () => void
  noteQuitIntent: () => void
  sendUiEvent: <T>(event: EventDefinition<T>, ...payload: T extends void ? [] : [T]) => void
  busyAgents: () => Promise<number | null>
}

/**
 * Feed, update state, checks, downloads and install. Called once, at module load of main.ts; creating it points
 * electron-updater at the feed and registers the updater listeners (through the factories below), in this order.
 */
export function createUpdateHost(deps: UpdateHostDeps) {
  const { updaterLogger, updateChannel, updateFeed, updateFeedConfig, localSigning } = deps.setup
  const { buildDistribution, isTestMode, focusMainWindow, noteQuitIntent, sendUiEvent } = deps

  const updaterPolicy = resolveUpdaterPolicy({
    isPackaged: app.isPackaged,
    distribution: parseBuildDistribution(buildDistribution),
    channel: updateChannel,
  })

  // @@@5737 两道闸,缺一不可:
  //  ① 源:查**自己这条通道**的 feed(正式↔正式、Beta↔Beta)。打包期 app-update.yml 烧的就是同一个值,
  //     不再运行期覆盖 —— 覆盖成别条通道正是 #5737 那个洞:拿另一个应用的包去原地换,签名判据必不过。
  //  ② 目标:正式通道拒收预发布版(即便 feed 被误发,#2177 最初就是照这条假设查的);Beta 通道整条
  //     都是预发布版,只挡形状不对的。见 rejectPrereleaseTarget。
  // allowDowngrade 保持默认 false:feed 比本地旧时(如 Windows feed 尚停在 0.0.1)只是不提示。
  // 只在打包版设:dev 下 electron-updater 本就因缺 app-update.yml 报错(开发者不该被线上 feed 打扰),
  // 设了反而会让 dev 的手动「检查更新」真去查线上 feed —— 保持 dev 行为不变。
  if (!updaterPolicy.enabled) {
    if (app.isPackaged) updaterLogger.warn({ reason: updaterPolicy.reason }, updaterPolicy.messageKey)
  } else if (updateFeedConfig) {
    autoUpdater.setFeedURL(updateFeedConfig)
  } else {
    // 不可达:没有通道的 tier 在 resolveUpdaterPolicy 里就被关掉了。真走到这儿说明那两处判断分叉了 ——
    // 而分叉的表现会是「更新器起来了但查的是空地址」,静默失败,所以在这里喊出来。
    updaterLogger.error(
      { channel: updateChannel },
      '[updater] 通道已启用却没有 feed 地址 —— resolveUpdateChannel 与 resolveUpdaterPolicy 判断分叉'
    )
  }

  /**
   * @@@5837 更新状态是主进程的一个**值**,不是一串发过就没的事件。
   *
   * 出事的形状:「包已经下好、等你按一下」只在 update-downloaded 那一刻推一次,之后就只活在
   * 渲染层攒的 React state 里。整窗重载、用户关掉横幅、下好的那一刻窗口不在 —— 任意一条都会把它
   * 弄丢,而**唯一的安装入口**(横幅的「立即重启更新」/ 关于页的「重启以安装」)全挂在它上面。
   * owner 2026-09-18 实测:包 10:01 就下好躺在本地,11:24 连按三次「检查更新」,三次都答
   * 「发现新版本」,界面上一个能按的东西都没有,更新做不下去。
   *
   * 所以现在它是一个可以**问**的值(`updates:state`):主进程记着,界面什么时候上来都能取到。
   * 推送照旧,但推送只是「顺便告诉你一声」,不再是这条事实唯一的载体 —— 因此也不必在每一个
   * 「界面可能丢了」的地方各补一次推送。
   */
  const updaterState = createUpdateState<UpdateCheckResult>({ success: true, status: 'idle', updateInfo: null })

  /** 状态源的**唯一写入口**:先落到值上,再顺便推一条给界面。退不回去的东西也不推。 */
  function emitUpdateStatus(payload: UpdateCheckResult, withdrawStaged = false): VersionedUpdateState<UpdateCheckResult> {
    const published = updaterState.publish(payload, withdrawStaged)
    if (published === null) {
      updaterLogger.info(
        { kept: updaterState.current.status, dropped: payload.status },
        `已经有下好的包在等用户按下,忽略 ${payload.status}`,
      )
      return updaterState.current
    }
    sendUiEvent(MAIN_UI_EVENTS.updateStatus, published)
    return published
  }

  // @@@2177 第二道闸:更新目标必须是稳定版。命中预发布版 = 稳定 feed 被误发了 beta(发布事故),
  // 此时按 spec 不向任何人提示它;告警留痕(fail loud),对用户呈现「已是最新版本」——没有可更新的
  // 稳定目标,与 spec「最新发布的是测试版 → 不提示任何人」一致。返回 true 表示已拦截。
  function rejectPrereleaseTarget(updateInfo: unknown, where: string): boolean {
    if (!shouldRejectUpdateTarget(updateInfo, updateChannel)) return false
    const version = (updateInfo as { version?: unknown } | null)?.version
    console.warn(
      `[updater] 拒绝把这条当更新目标(${where}): ${String(version)} — ${updateChannel} 通道的 feed ${String(updateFeed)} 疑似被误发`
    )
    return true
  }

  const clientLimit = createClientLimit({
    channel: updateChannel,
    platform: process.platform,
    installed: () => app.getVersion(),
    read: () => readMaxClientVersion((error) => updaterLogger.warn({ error: String(error) },
      '[updater] the server did not say which client version it supports; checking without a limit')),
    fetch: (url, init) => egress.fetch(url, init),
  })
  // Also covers what the usual feed offers to a client at or past the limit.
  const supportedHere = autoUpdater.isUpdateSupported
  autoUpdater.isUpdateSupported = async (info) => !clientLimit.holds(info.version) && await supportedHere(info)
  /** The feed the running check reads: the mac dmg path downloads from the same place. */
  let feedRead = updateFeed
  const query = async () => {
    const feed = await clientLimit.feed()
    if (feed) {
      feedRead = feed.url
      autoUpdater.setFeedURL(feed)
    }
    return autoUpdater.checkForUpdates()
  }
  const updateChecks = createUpdateChecks({
    policy: () => updaterPolicy,
    blocked: (policy) => {
      updaterLogger.warn(
        { reason: policy.reason },
        `check blocked (${policy.reason}): ${policy.messageKey}`,
      )
      return emitUpdateStatus({
        success: false,
        status: policy.status,
        updateInfo: null,
        messageKey: policy.messageKey,
      })
    },
    query,
    current: () => updaterState.current,
    warn: (message, detail) => console.warn(message, detail),
    automatic: !isTestMode,
  })

  // 下载进度/完成经状态值回流渲染层(update-flow.ts);两个入口:静默下载(@@@5576)与用户点「更新」(@@@1578)。
  // @@@663 mac 老包走 dmg 半自动:下载 dmg(按架构+sha512 校验)→ shell.openPath 打开,用户拖装+系统
  // 授权。@@@5576 起这条路只留给 ad-hoc 存量包,签名包走原生 Squirrel(判据见 shouldUseDmgPath)。
  let dmgDownloadInFlight = false // 重入闸:双击/双窗口重复触发时后到的直接忽略,不并发下同一包

  function startMacDmgDownload(): void {
    if (dmgDownloadInFlight) return
    dmgDownloadInFlight = true
    void downloadMacDmgUpdate()
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err)
        console.warn('[updater] mac dmg download failed:', message)
        emitUpdateStatus({ success: false, status: 'error', updateInfo: null, message })
      })
      .finally(() => { dmgDownloadInFlight = false })
  }

  async function downloadUpdate(): Promise<void> {
    if (!updaterPolicy.enabled) {
      emitUpdateStatus({
        success: false,
        status: updaterPolicy.status,
        updateInfo: null,
        messageKey: updaterPolicy.messageKey,
      })
      return
    }
    await updateFlow.download()
  }

  async function downloadMacDmgUpdate(): Promise<void> {
    // 快照:30min 周期 check 可能在下载中途覆写 lastUpdateInfo,完成事件必须报实际下的那个版本
    const info = updateFlow.lastUpdateInfo
    const base = feedRead ?? ''
    if (!info?.files?.length) throw new Error(hostCopy().hostErrors.updateFilesMissing)
    const file = pickMacDmgFile(info.files, process.arch)
    // @@@2177 base 必须与 setFeedURL 覆盖后的源同一个:feed yml 里的 url 是相对文件名,拿打包内
    // app-update.yml 的 base(beta 包=beta 目录)去拼稳定包名只会 404。用这次检查读的那一个(feedRead)。
    if (!info.version || !file.sha512?.trim()) throw new Error('Cannot verify the selected DMG and SHA-512 digest')
    const candidate = { version: info.version, file }
    const dmgPath = await downloadDmg({
      // dmg 的 base 必须与 setFeedURL 用的同一个 —— feed yml 里的 url 是相对文件名。
      fileUrl: new URL(file.url, base).toString(),
      expectedSha512: file.sha512,
      destDir: app.getPath('temp'),
      // @@@1961 dmg 手动下载也报进度(原生路径靠 autoUpdater download-progress)。
      onProgress: (received, total) => updateFlow.markDownloading(total > 0 ? (received / total) * 100 : 0)
    })
    const offer = await query()
    if (!offer?.isUpdateAvailable || !offersPackage(offer.updateInfo, candidate) || !offersPackage(updateFlow.lastUpdateInfo, candidate)) return
    const openError = await shell.openPath(dmgPath)
    if (openError) throw new Error(hostText(hostCopy().hostErrors.updateOpenFailed, { detail: openError }))
    emitUpdateStatus({
      success: true,
      status: 'downloaded-manual',
      updateInfo: info,
      messageKey: 'about.updateDownloadedManual'
    })
  }

  // @@@5747 安装这一步曾经整个卡死过(owner 2026-09-17 实测):包下好了、Squirrel 的 ShipIt 也备好了,
  // 但进程从没退出,界面永远停在「正在重启…」。事后翻现场只能靠 ShipIt 自己的日志 —— 我们这侧一条都没有。
  // 所以这条路径现在满足三件事:
  //   ① 每一步都留痕(下面的 updaterLogger),下次再卡有得查;
  //   ② 有看门狗,库那条路若卡在「等一个不会再来的事件」上,到点我们自己走停机退出 ——
  //      ShipIt 已经备好包,退出即安装。宁可少一次自动重开,也不能让人对着「正在重启…」干等;
  //   ③ 退出时**不用硬杀**(见 before-quit 里的 exit 分支):硬杀会连 Squirrel 的「装完重开」一起跳过。
  // @@@5793 Squirrel 备好包了没、退出最后一步怎么交给它:见 ./update-quit 的 createSquirrelHandoff。
  const squirrelHandoff = createSquirrelHandoff({
    platform: process.platform,
    onStaged: (listener) => { nativeAutoUpdater.on('update-downloaded', listener) },
    quitAndInstall: () => nativeAutoUpdater.quitAndInstall(),
    logInfo: (detail, message) => updaterLogger.info(detail, message),
    logWarn: (detail, message) => updaterLogger.warn(detail, message),
    logError: (detail, message) => updaterLogger.error(detail, message),
  })

  // 顺序、看门狗、重复按下这三件事在 ./update-quit 里,连同 #5793 的根因一起写在那个文件的头注释。
  const updateQuit = createUpdateQuit({
    markQuitIntent: noteQuitIntent,
    // NSIS shows installation progress and relaunches the app when installation finishes.
    handOff: () => {
      emitUpdateStatus({ success: true, status: 'installing', updateInfo: updaterState.current.updateInfo })
      // The installer inherits this and updates this installation when the machine has two (update-pages.nsh).
      // Not the updater's installDirectory: Node quotes a `/D=` path with spaces, and NSIS keeps the quote.
      process.env.GUGU_UPDATE_FROM = dirname(process.execPath)
      autoUpdater.quitAndInstall(false, true)
    },
    quitApp: () => app.quit(),
    logInfo: (detail, message) => updaterLogger.info(detail, message),
    logWarn: (detail, message) => updaterLogger.warn(detail, message),
    logError: (detail, message) => updaterLogger.error(detail, message),
  })

  // 发现 → 静默下载 → 下好 → 按下安装的接线在 ./update-flow(检查失败与下载失败的分界写在那个文件头)。
  const updateFlow = createUpdateFlow({
    updater: {
      onUpdateAvailable: (listener) => { autoUpdater.on('update-available', listener) },
      onUpdateNotAvailable: (listener) => { autoUpdater.on('update-not-available', listener) },
      onDownloadProgress: (listener) => { autoUpdater.on('download-progress', listener) },
      onUpdateDownloaded: (listener) => { autoUpdater.on('update-downloaded', listener) },
      onError: (listener) => {
        autoUpdater.on('error', (error) => {
          console.warn('[updater] error:', error.message)
          listener(error)
        })
      },
      checkForUpdates: query,
      downloadUpdate: () => autoUpdater.downloadUpdate(),
    },
    enabled: updaterPolicy.enabled,
    getState: () => updaterState.current,
    emit: emitUpdateStatus,
    onReady: () => sendUiEvent(MAIN_UI_EVENTS.updateReady),
    rejectTarget: (info) => rejectPrereleaseTarget(info, 'update-available'),
    nothingNewerKey: (info) => info.version ? clientLimit.nothingNewerKey(info.version) : 'about.updateUpToDate',
    dmg: {
      applies: (info) => process.platform === 'darwin' && shouldUseDmgPath(info?.files, localSigning()),
      start: startMacDmgDownload,
    },
    updateQuit,
    busyAgents: deps.busyAgents,
    confirmInterrupt: (count) => {
      focusMainWindow()
      return confirmInterrupt(deps.mainWindow(), interruptCopy(hostCopy(), 'updateRestart', count))
    },
    logInfo: (message, detail) => updaterLogger.info(detail ?? {}, message),
    logWarn: (message, detail) => updaterLogger.warn(detail ?? {}, message),
  })

  function installUpdate(): Promise<void> {
    return updateFlow.install()
  }

  return { updaterState, updateChecks, squirrelHandoff, updateQuit, downloadUpdate, installUpdate }
}
