// Silent downloads appear on the desktop rail; the floating notice waits until ready.
// Older unsigned macOS installs can open a DMG for manual installation.
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Download, CheckCircle2, AlertTriangle } from '@/lib/icons'
import { persistentNotices, useNotice } from '../lib/notices'
import { UI_EVENTS } from '../lib/uiEvents'
import { platform } from '../platform'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import { classifyUpdateError, type UpdateErrorReason } from '../lib/updateError'
import { rendererLogger } from '../lib/log'
import { UpdateRailButton } from './UpdateRailButton'
import { createUpdateStateReceiver } from '../../shared/update-state'

// #663 Unsigned macOS updates open the downloaded DMG and ask the user to drag-install, without a restart action.
// #2126 Show a failure reason and retry after download or install errors. ❌ A silent revert invites repeated clicks.
type UpdatePhase = 'idle' | 'available' | 'downloading' | 'ready' | 'manual-install' | 'failed'

/** 主进程那个状态值的形状(main.ts UpdateCheckResult),推来的与问来的是同一个东西。 */
type UpdateStatusDetail = { revision?: unknown; status?: unknown; updateInfo?: { version?: unknown } | null; message?: unknown; percent?: unknown }

type UpdatePlacement = 'floating' | 'rail'
type UpdateInstallation = false | 'checking' | 'restarting'

const updateLog = rendererLogger('update-banner')

export function UpdateBanner({ placement = 'floating' }: { placement?: UpdatePlacement }) {
  const { t } = useTranslation('main')
  const model = useUpdateBannerState(placement)
  const { phase, failReason } = model

  // @@@4891 状态码/原始报错进日志不进横幅:HTTP 码对客服定位有用、对用户没有意义(owner 拍板)。
  // rendererLogger 会回传主进程,落 userData/logs/gugu-main.log —— 用户报问题时可随反馈勾选一并上传(#4899)。
  // 必须在任何 early return 之前调用:hook 的调用顺序不许随渲染分支变。
  useEffect(() => {
    if (phase !== 'failed' || !failReason) return
    updateLog.error({
      code: failReason.code,
      ...(failReason.code === 'server' ? { status: failReason.status } : {}),
      ...(failReason.code === 'raw' ? { message: failReason.message } : {}),
    }, '更新失败')
  }, [phase, failReason])

  // web/不支持更新的平台不渲染(事件也不会来，双保险)。
  const visible = platform.capabilities.appUpdates && phase !== 'idle'

  const labels = updateBannerLabels(model, t)

  // 手机上是横幅位上的一条常驻提示(桌面在栏底,见下);关闭钮与「稍后」都只收起这一次。
  // Each offered version is its own matter, so the key names it: a closed card does not keep the next release away.
  // ❌ Never `null` here: idle is also「not checked yet」and a failed check, neither of which ends the matter.
  const noticeKey = `app-update:${model.version ?? ''}`
  useNotice(noticeKey, placement === 'floating' && visible ? renderUpdateNotice(noticeKey, model, labels, t) : undefined)

  return visible && placement === 'rail' ? renderUpdateRail(model, labels, t) : null
}

function useUpdateBannerState(placement: UpdatePlacement) {
  const [phase, setPhase] = useState<UpdatePhase>('idle')
  const [version, setVersion] = useState<string | null>(null)
  // The host rechecks the feed before restarting or downloading a newer build.
  // ❌ A click does not mean restarting yet: the host may report a newer build that still needs downloading.
  const [installing, setInstalling] = useState<UpdateInstallation>(false)
  const installInFlight = useRef(false)
  const receiveStatus = useRef(createUpdateStateReceiver())
  // @@@1961 下载进度百分比(0–100),取自宿主的 'downloading' 状态值;null = 还没有第一条进度(准备中)。
  const [percent, setPercent] = useState<number | null>(null)
  // @@@2126 失败原因(人话);仅 failed 态显示。
  const [failReason, setFailReason] = useState<UpdateErrorReason | null>(null)
  // #2062 The once-bound event handler reads the current phase via the ref. StrictMode can rerun a state updater, so keep effects outside it.
  const phaseRef = useRef<UpdatePhase>('idle')
  phaseRef.current = phase

  useEffect(() => {
    // Pushed events and the initial query share revision ordering and transitions.
    // @@@5837 Separate push and query transitions once lost “download ready” on one path.
    const applyStatus = (detail: UpdateStatusDetail | null | undefined) => {
      if (!receiveStatus.current(detail)) return
      const offered = detail?.updateInfo?.version
      if (typeof offered === 'string') setVersion(offered)
      switch (detail?.status) {
        case 'not-available':
        case 'error': {
          const failure = updateFailure(detail, phaseRef.current, installInFlight.current)
          phaseRef.current = failure ? 'failed' : 'idle'
          setPhase(phaseRef.current)
          setFailReason(failure)
          installInFlight.current = false
          setInstalling(false)
          break
        }
        case 'downloaded':
        case 'installing': {
          const restarting = detail.status === 'installing'
          phaseRef.current = 'ready'
          setPhase('ready')
          installInFlight.current = restarting
          setInstalling(restarting ? 'restarting' : false)
          break
        }
        case 'downloading':
          if (!shouldShowUpdateDownload(placement, phaseRef.current)) break
          phaseRef.current = 'downloading'
          setPhase('downloading')
          setInstalling(false)
          setFailReason(null)
          setPercent(typeof detail.percent === 'number' && Number.isFinite(detail.percent) ? detail.percent : null)
          break
        case 'downloaded-manual':
          setPhase('manual-install')
          break
        case 'available':
          setPhase(previous => updateAvailablePhase(previous, placement))
          break
      }
    }
    const onStatus = (event: Event) => applyStatus((event as CustomEvent<UpdateStatusDetail>).detail)
    window.addEventListener(UI_EVENTS.updateStatus, onStatus)
    // Restore an already downloaded update after a renderer reload.
    // @@@5837 A renderer reload loses local state even when the host already has the package. Without the query the only install entry disappears.
    void Promise.resolve(platform.updateState?.())
      .then((state) => applyStatus(state as UpdateStatusDetail | null))
      .catch((err: unknown) => updateLog.error({ err: err instanceof Error ? err.message : String(err) }, 'read update state failed'))
    return () => window.removeEventListener(UI_EVENTS.updateStatus, onStatus)
  }, [placement])

  // The host reports progress; a failed download call shows the existing retry action.
  // @@@2126 Only the host decides downloading. A rejected start must enter the failure state; silently showing “available” invites another failed click.
  const startDownload = () => {
    void Promise.resolve(platform.downloadUpdate()).catch((err: unknown) => {
      setFailReason(classifyUpdateError(err instanceof Error ? err.message : String(err)))
      setPhase('failed')
    })
  }

  const install = () => {
    if (installInFlight.current) return
    installInFlight.current = true
    setInstalling('checking')
    void Promise.resolve(platform.installUpdate())
      .catch(() => { installInFlight.current = false; setInstalling(false) })
  }
  return { phase, version, installing, percent, failReason, install, startDownload }
}

// The host filters transient check failures while staged. Only a failed
// user-visible operation needs a retry action when the host clears readiness.
function updateFailure(detail: UpdateStatusDetail, phase: UpdatePhase, installing: boolean) {
  if (detail.status !== 'error') return null
  if (!installing && phase !== 'downloading' && phase !== 'failed') return null
  return classifyUpdateError(typeof detail.message === 'string' ? detail.message : '')
}

// @@@5576 The About rail can show background progress. The floating banner stays quiet
// until the download is ready unless the person started an update or retry.
function shouldShowUpdateDownload(placement: UpdatePlacement, prev: UpdatePhase): boolean {
  return placement === 'rail' || prev === 'available' || prev === 'failed' || prev === 'downloading' || prev === 'ready'
}

// #2126 A background check must not reset failed to available; the error remains until retry or dismissal.
function updateAvailablePhase(prev: UpdatePhase, placement: UpdatePlacement): UpdatePhase {
  // A phone may repeat its offer while transferring. On the desktop the
  // host only publishes available after an automatic download has ended.
  if (placement === 'floating' && prev === 'downloading') return prev
  return prev === 'ready' || prev === 'manual-install' || prev === 'failed' ? prev : 'available'
}

type UpdateBannerState = ReturnType<typeof useUpdateBannerState>
type UpdateBannerLabels = ReturnType<typeof updateBannerLabels>

function updateBannerLabels({ phase, version, failReason }: UpdateBannerState, t: TFunction<'main'>) {
  const ready = phase === 'ready'
  const downloading = phase === 'downloading'
  const manualInstall = phase === 'manual-install'
  const failed = phase === 'failed'
  const title = failed
    ? t('shell.update.failedTitle')
    : manualInstall
      ? t('shell.update.manualTitle')
      : ready
        ? t('shell.update.readyTitle')
        : downloading
          ? t('shell.update.downloadingTitle')
          : version
            ? t('shell.update.availableVersion', { version: version.replace(/^v/, '') })
            : t('shell.update.availableTitle')
  const sub = failed
    ? (!failReason ? t('shell.update.errorFallback')
      : failReason.code === 'raw' ? failReason.message : t(`shell.update.errors.${failReason.code}`))
    : manualInstall
      ? t('shell.update.manualDescription')
      : ready
        ? t('shell.update.readyDescription')
        : downloading
          ? t('shell.update.downloadingDescription')
          : t('shell.update.availableDescription')
  return { ready, downloading, manualInstall, failed, title, sub }
}

function updatePercent(percent: number): number {
  return percent >= 100 ? 100 : Math.min(99, Math.round(percent))
}

function renderUpdateNotice(
  noticeKey: string,
  { phase, percent, installing, startDownload, install }: UpdateBannerState,
  { failed, ready, manualInstall, downloading, title, sub }: UpdateBannerLabels,
  t: TFunction<'main'>,
) {
  const busy = ready && installing !== false
  return {
    title, ongoing: true,
    icon: failed ? <AlertTriangle size={16} /> : ready || manualInstall ? <CheckCircle2 size={16} /> : <Download size={16} />,
    description: <div data-testid={AUTOMATION_TEST_IDS.updateBanner} data-phase={phase} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>{sub}</div>

      {/* @@@1961 downloading：进度条 + 百分比。percent=null(尚无进度事件)→「准备下载…」不确定态。 */}
      {downloading && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ height: 6, borderRadius: 'var(--radius-capsule)', overflow: 'hidden', background: 'var(--border-strong)' }}>
            <div
              data-testid="update-download-progress-bar"
              style={{
                height: '100%',
                width: `${percent === null ? 0 : updatePercent(percent)}%`,
                background: 'var(--primary)',
                // @@@4323 这里的 width 就是数据本身(下载进度),不是布局收放。保留动 width,只把时长收编回 token。
                transition: 'width var(--transition-normal)',
              }}
            />
          </div>
          <div style={{ fontSize: 'var(--font-caption)', textAlign: 'right' }}>
            {percent === null ? t('shell.update.preparing') : `${updatePercent(percent)}%`}
          </div>
        </div>
      )}

      {/* #2126 Keep retry visible on failure. Remount actions when a download becomes an install. */}
      {(phase === 'available' || failed || ready) && (
        <div key={ready ? 'install' : 'download'} style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            data-testid={ready ? AUTOMATION_TEST_IDS.updateInstallButton
              : failed ? AUTOMATION_TEST_IDS.updateRetryButton : AUTOMATION_TEST_IDS.updateDownloadButton}
            disabled={busy}
            onClick={ready ? install : startDownload}
            style={primaryBtnStyle(busy)}
          >
            {ready ? updateInstallLabel(installing, t) : failed ? t('shell.update.retry') : t('shell.update.download')}
          </button>
          <button type="button" onClick={() => persistentNotices.defer(noticeKey)} style={laterBtnStyle}>
            {t('shell.update.later')}
          </button>
        </div>
      )}
    </div>,
  }
}

function renderUpdateRail(model: UpdateBannerState, labels: UpdateBannerLabels, t: TFunction<'main'>) {
  const { phase, version, percent, installing, install, startDownload } = model
  const { title, sub, failed, manualInstall, ready, downloading } = labels
  const label = downloading ? `${title}${percent === null ? '' : ` ${updatePercent(percent)}%`}`
    : installing || ready ? updateInstallLabel(installing, t)
    : failed ? t('shell.update.retry') : manualInstall ? title : t('shell.update.download')
  return (
    <UpdateRailButton
      label={label}
      description={failed || manualInstall ? sub : phase === 'available' && version ? title : ''}
      progress={downloading ? percent : undefined}
      busy={downloading || installing !== false}
      failed={failed}
      onClick={manualInstall ? undefined : ready ? install : startDownload}
    />
  )
}

function updateInstallLabel(installing: UpdateInstallation, t: TFunction<'main'>) {
  return installing === 'checking' ? t('about.checking', { ns: 'settings' })
    : t(installing === 'restarting' ? 'shell.update.restarting' : 'shell.update.restartNow')
}

function primaryBtnStyle(busy: boolean): React.CSSProperties {
  return {
    flex: 1, height: 32, borderRadius: 'var(--radius-control)', border: 'none',
    cursor: busy ? 'default' : 'pointer',
    background: 'var(--primary)', color: 'var(--primary-fg)',
    fontSize: 'var(--font-body)', fontWeight: 600, opacity: busy ? 0.6 : 1,
  }
}

const laterBtnStyle: React.CSSProperties = {
  height: 32, padding: '0 12px', borderRadius: 'var(--radius-control)',
  border: '1px solid var(--border-strong)', background: 'transparent',
  cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 'var(--font-body)',
}
