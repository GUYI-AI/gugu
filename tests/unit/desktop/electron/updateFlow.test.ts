// 更新接线(apps/desktop/electron/update-flow.ts):检查失败与下载失败必须分开(复核 113 delta 3)。
//
// Only transport is deferred. AppUpdater owns its actual download promise and reuse window.
// - checkForUpdates 查到新版 → 同步发 update-available,再 resolve;查失败 → 先发 'error',再 reject
//   (AppUpdater.js:264-273)。
// - downloadUpdate 下好 → 发 update-downloaded,再 resolve;下失败 → 先发 'error'(dispatchError),再 reject。
// 状态值用产品同一条 updateStateAdvances,安装交接用真的 createUpdateQuit,只把交接(handOff)记下来。
import { createHash } from 'node:crypto'
import { AppUpdater } from 'electron-updater/out/AppUpdater'
import { describe, expect, it, vi } from 'vitest'
import { createUpdateFlow, type UpdateInfoLike, type UpdateStatus, type UpdateStatusPayload } from '../../../../apps/desktop/electron/update-flow'
import { createUpdateQuit } from '../../../../apps/desktop/electron/update-quit'
import { updateStateAdvances } from '../../../../apps/desktop/shared/update-policy'

type Deferred = { promise: Promise<unknown>; resolve: () => void; reject: (error: Error) => void }
function deferred(): Deferred {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<unknown>((res, rej) => { resolve = () => res(undefined); reject = rej })
  promise.catch(() => {}) // 拒绝由被测代码处理;这里只防未处理告警
  return { promise, resolve, reject }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))

const checksum = (value: string) => createHash('sha512').update(value).digest('base64')
const packageUrl = (version: string) => version + '-arm64.zip'

function rig(options: { busyAgents?: () => number | null; confirmInterrupt?: (count: number | null) => Promise<boolean> } = {}) {
  const listeners = new Map<string, Array<(arg?: unknown) => void>>()
  const on = (event: string) => (listener: (arg: never) => void) => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener as (arg?: unknown) => void])
  }
  const fire = (event: string, arg?: unknown) => { for (const l of listeners.get(event) ?? []) l(arg) }

  let feed: string | null = null // feed 上的最新版;null = 查不到(离线)
  let digest = 'first'
  let custom: UpdateInfoLike | null = null
  let installedDigest: string | undefined
  const handOffDigests: Array<string | undefined> = []
  let pendingDownload: Deferred | null = null
  let pendingInfo: UpdateInfoLike | null = null
  const downloads: string[] = []
  const handOffs: string[] = []
  let status: UpdateStatus = 'idle'
  let state: UpdateStatusPayload = { success: true, status, updateInfo: null }
  let stagedVersion: string | null = null
  const statuses: UpdateStatus[] = []

  const native = {
    updateInfoAndProvider: { info: {} as UpdateInfoLike, provider: {} },
    _logger: { info() {} },
    computeRequestHeaders: () => ({}),
    dispatchError: (error: Error) => fire('error', error),
    doDownloadUpdate: () => {
      pendingInfo = native.updateInfoAndProvider.info
      downloads.push(pendingInfo.version ?? '?')
      pendingDownload = deferred()
      return pendingDownload.promise
    },
  }

  // 与产品同一个入口(autoUpdater.checkForUpdates):按下安装和周期检查都走它。
  const checkForUpdates = async () => {
    if (feed === null) {
      const error = new Error('net::ERR_INTERNET_DISCONNECTED')
      fire('error', error)
      throw error
    }
    const updateInfo = custom ?? { version: feed, files: [{ url: packageUrl(feed), sha512: checksum(digest) }] }
    native.updateInfoAndProvider.info = updateInfo
    const isUpdateAvailable = feed !== '0.2.90-beta.1.1'
    fire(isUpdateAvailable ? 'update-available' : 'update-not-available', updateInfo)
    return { updateInfo, isUpdateAvailable }
  }

  const updateQuit = createUpdateQuit({
    markQuitIntent: () => {},
    handOff: () => { handOffs.push(stagedVersion ?? 'none'); handOffDigests.push(installedDigest) },
    quitApp: () => {},
    logInfo: () => {}, logWarn: () => {}, logError: () => {},
  }, { schedule: () => ({ cancel: () => {} }), defer: (run) => run() })

  const flow = createUpdateFlow({
    updater: {
      onUpdateAvailable: on('update-available'),
      onUpdateNotAvailable: on('update-not-available'),
      onDownloadProgress: on('download-progress'),
      onUpdateDownloaded: on('update-downloaded'),
      onError: on('error'),
      checkForUpdates,
      downloadUpdate: () => Reflect.apply(AppUpdater.prototype.downloadUpdate, native, []),
    },
    enabled: true,
    getState: () => state,
    emit: (payload: UpdateStatusPayload, withdrawStaged) => {
      if (!updateStateAdvances(status, payload.status, withdrawStaged)) return
      state = payload
      status = payload.status
      statuses.push(payload.status)
      if (payload.status === 'downloaded') stagedVersion = (payload.updateInfo as { version: string }).version
    },
    onReady: () => {},
    rejectTarget: () => false,
    nothingNewerKey: () => 'about.updateUpToDate',
    dmg: { applies: () => false, start: () => {} },
    updateQuit,
    busyAgents: async () => (options.busyAgents ?? (() => 0))(),
    confirmInterrupt: options.confirmInterrupt ?? (async () => true),
    logInfo: () => {},
    logWarn: () => {},
  })

  return {
    flow,
    get status() { return status },
    get stagedVersion() { return stagedVersion },
    statuses,
    handOffs,
    handOffDigests,
    setOffer: (info: UpdateInfoLike) => { custom = info; feed = info.version ?? null },
    downloads,
    setFeed: (version: string | null, sha512 = 'first') => { feed = version; custom = null; digest = sha512 },
    /** 周期检查(main.ts 的 checkForUpdates 包了一层 try/catch,失败只告警)。 */
    periodicCheck: async () => { await checkForUpdates().catch(() => {}); await flush() },
    finishDownload: async () => {
      const d = pendingDownload!
      const file = packageUrl(pendingInfo!.version!)
      installedDigest = pendingInfo!.files?.find(f => f.url === file)?.sha512
      fire('update-downloaded', { ...pendingInfo, downloadedFile: '/pending/' + file })
      d.resolve()
      await flush()
      if (pendingDownload === d) pendingDownload = null
    },
    failDownload: async (message = 'net::ERR_CONNECTION_RESET') => {
      const d = pendingDownload!
      d.reject(new Error(message))
      await flush()
      if (pendingDownload === d) pendingDownload = null
    },
    /** 用户按「重启更新」。 */
    clickInstall: async () => { await flow.install(); await flush() },
  }
}

/** 起点:V2 已经静默下好在等人按。 */
async function staged(version = '0.2.90-beta.2.1', options: Parameters<typeof rig>[0] = {}) {
  const r = rig(options)
  r.setFeed(version)
  await r.periodicCheck()
  await r.finishDownload()
  expect(r.status).toBe('downloaded')
  expect(r.stagedVersion).toBe(version)
  return r
}

describe('desktop restart consent', () => {
  it('Later leaves the staged update ready without arming a later quit', async () => {
    const asked: Array<number | null> = []
    const r = await staged(undefined, { busyAgents: () => 2, confirmInterrupt: async n => { asked.push(n); return false } })
    await r.clickInstall()
    expect(asked).toEqual([2])
    expect(r.handOffs).toEqual([])
    expect(r.status).toBe('downloaded')
    r.setFeed('0.2.90-beta.3.1')
    await r.periodicCheck()
    await r.finishDownload()
    expect(r.handOffs).toEqual([])
  })

  it.each([0, 1, 2])('rechecks after downloading: accepted 1, current %i', async current => {
    let busy = 1
    const asked: Array<number | null> = []
    const r = await staged(undefined, { busyAgents: () => busy, confirmInterrupt: async n => { asked.push(n); return n === 1 } })
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    busy = current
    await r.finishDownload()
    expect(asked).toEqual(current > 1 ? [1, 2] : [1])
    expect(r.handOffs).toEqual(current > 1 ? [] : ['0.2.90-beta.3.1'])
    if (current > 1) {
      r.setFeed('0.2.90-beta.4.1')
      await r.periodicCheck()
      await r.finishDownload()
      expect(r.handOffs).toEqual([])
    }
  })

  it('serializes repeated clicks while the confirmation is open', async () => {
    const answer = deferred()
    const asked: Array<number | null> = []
    const r = await staged(undefined, { busyAgents: () => 2, confirmInterrupt: async n => { asked.push(n); await answer.promise; return true } })
    const first = r.clickInstall()
    const second = r.clickInstall()
    await vi.waitFor(() => expect(asked).toEqual([2]))
    answer.resolve()
    await Promise.all([first, second])
    expect(r.handOffs).toHaveLength(1)
  })

  it.each([
    ['missing backend', (): number | null => null],
    ['failed backend', (): number | null => { throw new Error('activity unavailable') }],
  ] as const)('asks without a count when activity is unavailable: %s', async (_name, busyAgents) => {
    for (const approve of [false, true]) {
      const asked: Array<number | null> = []
      const r = await staged(undefined, { busyAgents, confirmInterrupt: async n => { asked.push(n); return approve } })
      await r.clickInstall()
      expect(asked).toEqual([null])
      expect(r.handOffs).toHaveLength(approve ? 1 : 0)
      expect(r.status).toBe('downloaded')
    }
  })

  it('asks without a count if the backend becomes unavailable during a download', async () => {
    let busy: number | null = 1
    const asked: Array<number | null> = []
    const r = await staged(undefined, { busyAgents: () => busy, confirmInterrupt: async n => { asked.push(n); return n !== null } })
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    busy = null
    await r.finishDownload()
    expect(asked).toEqual([1, null])
    expect(r.handOffs).toEqual([])
  })

  it('clears consent without a count after the requested download fails', async () => {
    const asked: Array<number | null> = []
    const r = await staged(undefined, { busyAgents: () => null, confirmInterrupt: async n => { asked.push(n); return true } })
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    await r.failDownload()
    r.setFeed('0.2.90-beta.4.1')
    await r.periodicCheck()
    await r.finishDownload()
    expect(asked).toEqual([null])
    expect(r.handOffs).toEqual([])
  })
})

describe('withdrawn desktop updates', () => {
  const installed = '0.2.90-beta.1.1'
  const v2 = '0.2.90-beta.2.1', v3 = '0.2.90-beta.3.1'

  it('releases the real AppUpdater promise before switching from an in-flight v3 to v2', async () => {
    const r = rig()
    r.setFeed(v3, 'withdrawn')
    await r.periodicCheck()
    r.setFeed(v2, 'replacement')
    await r.periodicCheck()
    await r.finishDownload()
    await r.periodicCheck()
    expect(r.downloads).toEqual([v3, v2])
    await r.finishDownload()
    await r.clickInstall()
    expect(r.handOffs).toEqual([v2])
    expect(r.handOffDigests).toEqual([checksum('replacement')])
  })

  it('a withdrawn v3 failure cannot block a later v2 download', async () => {
    const r = rig()
    r.setFeed(v3)
    await r.periodicCheck()
    r.setFeed(installed)
    await r.periodicCheck()
    await r.failDownload()
    r.setFeed(v2, 'restored')
    await r.periodicCheck()
    expect(r.downloads).toEqual([v3, v2])
    await r.finishDownload()
    await r.clickInstall()
    expect(r.handOffDigests).toEqual([checksum('restored')])
  })

  it('keeps a replacement runnable when the superseded download rejects', async () => {
    const r = rig()
    r.setFeed(v3)
    await r.periodicCheck()
    r.setFeed(v2, 'replacement')
    await r.periodicCheck()
    await r.failDownload()
    expect(r.downloads).toEqual([v3, v2])
    await r.finishDownload()
    await r.clickInstall()
    expect(r.handOffDigests).toEqual([checksum('replacement')])
  })

  it('refuses a missing digest for the selected file even when another file has one', async () => {
    const r = await staged(v2)
    r.setOffer({ version: v2, files: [
      { url: packageUrl(v2) }, { url: 'app-x64.zip', sha512: checksum('other') },
    ] })
    await r.clickInstall()
    expect(r.handOffs).toEqual([])
    expect(r.status).toBe('error')
  })

  it.each([
    { version: v2, path: packageUrl(v2), sha512: checksum('top-level') },
    { version: v2, files: [{ url: packageUrl(v2), sha2: 'sha256-only' }] },
    { version: v2, files: [{ url: packageUrl(v2), sha512: '' }] },
  ])('refuses incomplete file identities: %j', async offer => {
    const r = rig()
    r.setOffer(offer)
    await r.periodicCheck()
    if (r.downloads.length) await r.finishDownload()
    await r.clickInstall()
    expect(r.handOffs).toEqual([])
    expect(r.status).toBe('error')
  })

  it('uses the selected file despite a reordered feed and different bytes for another architecture', async () => {
    const r = rig()
    const file = { url: packageUrl(v2), sha512: checksum('arm') }
    const other = { url: 'app-x64.zip', sha512: checksum('x64') }
    r.setOffer({ version: v2, files: [other, file] })
    await r.periodicCheck()
    await r.finishDownload()
    r.setOffer({ version: v2, files: [file, { ...other, sha512: checksum('changed') }] })
    await r.clickInstall()
    expect(r.downloads).toEqual([v2])
    expect(r.handOffDigests).toEqual([file.sha512])
  })

  it('withdraws a ready installer when a check returns the installed version', async () => {
    const r = await staged()
    r.setFeed(installed)
    await r.clickInstall()
    expect(r.status).toBe('not-available')
    expect(r.flow.lastUpdateInfo).toBeNull()
    expect(r.handOffs).toEqual([])
    await r.clickInstall()
    expect(r.handOffs).toEqual([])
  })

  it('installs only the older offered update when the withdrawn package was newer still', async () => {
    const r = await staged('0.2.90-beta.3.1')
    r.setFeed('0.2.90-beta.2.1')
    await r.clickInstall()
    expect(r.handOffs).toEqual([])
    await r.finishDownload()
    expect(r.handOffs).toEqual(['0.2.90-beta.2.1'])
  })

  it('does not hand off a previous digest under the same version', async () => {
    const r = await staged()
    r.setFeed('0.2.90-beta.2.1', 'replacement')
    await r.clickInstall()
    expect(r.handOffs).toEqual([])
    expect(r.downloads).toHaveLength(2)
    await r.finishDownload()
    expect(r.handOffs).toEqual(['0.2.90-beta.2.1'])
  })

  it('does not republish a withdrawn package on a late download event', async () => {
    const r = await staged()
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    r.setFeed(installed)
    await r.periodicCheck()
    await r.finishDownload()
    expect(r.status).toBe('not-available')
    expect(r.handOffs).toEqual([])
    r.setFeed('0.2.90-beta.4.1')
    await r.periodicCheck()
    await r.finishDownload()
    expect(r.handOffs).toEqual([])
  })

  it('checks again if the channel rolled back during a replacement download', async () => {
    const r = await staged()
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    r.setFeed(installed)
    await r.finishDownload()
    expect(r.status).toBe('not-available')
    expect(r.handOffs).toEqual([])
  })

  it('retains the action offline but waits for an affirmative check before installing', async () => {
    const r = await staged()
    r.setFeed(null)
    await r.clickInstall()
    expect(r.handOffs).toEqual([])
    expect(r.status).toBe('downloaded')
    r.setFeed('0.2.90-beta.2.1')
    await r.clickInstall()
    expect(r.handOffs).toEqual(['0.2.90-beta.2.1'])
  })
})

describe('按下后去下更新的一版', () => {
  it('feed 上有更新的 → 先下它,下好就装它(不是旧的那份)', async () => {
    const r = await staged()
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    expect(r.status).toBe('downloading')
    expect(r.handOffs).toEqual([])
    await r.finishDownload()
    expect(r.handOffs).toEqual(['0.2.90-beta.3.1'])
  })

  it('下载期间检查失败不打断下载，恢复联网后核对目标再安装', async () => {
    const r = await staged()
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    r.setFeed(null)
    await r.periodicCheck()
    expect(r.status).toBe('downloading') // 检查失败 ❌ 打断下载
    r.setFeed('0.2.90-beta.3.1')
    await r.finishDownload()
    expect(r.handOffs).toEqual(['0.2.90-beta.3.1'])
  })

  it('下载失败 → 不装、照实报错;以后静默下载下好也 ❌ 自己去装;再往后的静默失败照旧不打扰', async () => {
    const r = await staged()
    r.setFeed('0.2.90-beta.3.1')
    await r.clickInstall()
    await r.failDownload()
    expect(r.status).toBe('error') // 用户要的下载 ⇒ 横幅「更新失败 + 重试」
    expect(r.handOffs).toEqual([])

    r.setFeed('0.2.90-beta.4.1')
    await r.periodicCheck()
    await r.finishDownload()
    expect(r.status).toBe('downloaded')
    expect(r.handOffs).toEqual([]) // 装不装、何时装由用户决定

    r.setFeed('0.2.90-beta.5.1')
    await r.periodicCheck()
    await r.failDownload()
    expect(r.status).toBe('available') // @@@5576 静默失败退回「发现新版本」,❌ 弹错
    expect(r.handOffs).toEqual([])
  })
})

describe('没按过「重启更新」', () => {
  it('静默下载途中周期检查失败 → 下载照常下完,只是就绪,不装', async () => {
    const r = rig()
    r.setFeed('0.2.90-beta.2.1')
    await r.periodicCheck()
    expect(r.status).toBe('downloading')
    r.setFeed(null)
    await r.periodicCheck()
    expect(r.status).toBe('downloading')
    await r.finishDownload()
    expect(r.status).toBe('downloaded')
    expect(r.handOffs).toEqual([])
  })

  it('同一版下好之后,下一轮检查 ❌ 再下一遍', async () => {
    const r = await staged()
    await r.periodicCheck()
    expect(r.downloads).toEqual(['0.2.90-beta.2.1'])
    expect(r.status).toBe('downloaded')
  })
})
