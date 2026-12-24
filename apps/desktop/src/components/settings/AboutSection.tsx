import { useState } from 'react'
import { replica, useReplica, type Replica } from '../../lib/replica'
import { appVersion } from '../../lib/appVersion'
import { Unknown } from '../ui/Unknown'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import { UI_EVENTS } from '../../lib/uiEvents'
import { ChevronRight, Star } from '@/lib/icons'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { GUGU_REPO_URL } from '../../lib/guguRepo'
import { platform } from '../../platform'
import { Button } from '../ui/Button'
import { SettingsNote, SettingsPage } from './SettingsPrimitives'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { rendererLogger } from '../../lib/log'
import { brandLogo } from '@/lib/brand'
import { useBrand } from '@/lib/brand-react'
import { siteOrigin } from '@gugu/core/shared/siteOrigin'

const APP_ICON_URL = publicAssetPath('/assets/app/gugu-icon-512.png')
const updateLog = rendererLogger('about-update')

/** 主进程那个状态值的形状(main.ts UpdateCheckResult),推来的与问来的是同一个东西。 */
type UpdateStatusDetail = { revision?: unknown; status?: unknown; messageKey?: unknown; message?: unknown; percent?: unknown }

// 主进程给的是词表 key(它不知道界面是哪种语言);更新失败只显示通用提示。
// 'downloading' 不带 key:用横幅那一句「下载新版本中…」,百分比跟着状态值一起来(main.ts markDownloading)。
function updateStatusMessage(t: TFunction<'settings'>, detail: UpdateStatusDetail | null | undefined): string | null {
  if (detail?.status === 'installing') return t('shell.update.restarting', { ns: 'main' })
  if (detail?.status === 'downloading') {
    const title = t('shell.update.downloadingTitle', { ns: 'main' })
    return typeof detail.percent === 'number' ? `${title} ${Math.round(detail.percent)}%` : title
  }
  if (detail?.status === 'error') return t('shell.update.errorFallback', { ns: 'main' })
  if (typeof detail?.messageKey === 'string') return t(detail.messageKey)
  return typeof detail?.message === 'string' ? detail.message : null
}

// @@@5837 推来的状态和问来的状态是同一个东西、走同一个读模型:包可能早在几小时前就下好了,而那条推送只发过一次 ——
// 问来的那一份是「重启以安装」那个按钮的保底来源(横幅可以被关掉,这里不能没有)。宿主给推送和回答编同一串修订号:
// 只认比手上这一份新的,❌ 让晚到的回答盖掉更新的推送。
const revisionOf = (detail: UpdateStatusDetail | null | undefined) => {
  const value = detail?.revision
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}
const newer = (next: UpdateStatusDetail | null | undefined, current: UpdateStatusDetail | null | undefined) => {
  const revision = revisionOf(next)
  return revision !== null && revision > (revisionOf(current) ?? -1)
}
const appUpdateState: Replica<[], UpdateStatusDetail | null> = replica({
  name: 'appUpdateState',
  scope: 'device',
  read: async (): Promise<UpdateStatusDetail | null> => {
    const state = (await platform.updateState?.()) as UpdateStatusDetail | null | undefined
    const shown = appUpdateState.peek()
    const current = shown.state === 'value' ? shown.value : null
    return newer(state, current) || current === null ? state ?? null : current
  },
})
const applyStatus = (detail: UpdateStatusDetail | null | undefined) => {
  appUpdateState.set([], (current) => (newer(detail, current) ? detail ?? null : current ?? null))
}
window.addEventListener(UI_EVENTS.updateStatus, (event) => applyStatus((event as CustomEvent<UpdateStatusDetail>).detail))

export function AboutSection() {
  const { t } = useTranslation('settings')
  const own = useBrand()
  const showUpdates = platform.capabilities.appUpdates
  const reading = useReplica(appUpdateState, showUpdates ? [] : null)
  const updateStatus = reading.state === 'value' ? reading.value : null
  const [queryFailed, setQueryFailed] = useState(false)
  // true = checking for updates; a stored status = Update was clicked, waiting for the host to push a newer status.
  const [pending, setPending] = useState<boolean | UpdateStatusDetail>(false)
  const live = useReplica(appVersion, [])
  const version = live.state === 'value' ? live.value : null
  const updateMessage = updateStatusMessage(t, updateStatus)

  async function handleCheckForUpdates() {
    setPending(true)
    setQueryFailed(false)
    try {
      const result = await platform.checkForUpdates() as UpdateStatusDetail
      applyStatus(result)
      setQueryFailed(false)
    } catch (err) {
      updateLog.warn({ error: err instanceof Error ? err.message : String(err) }, 'Update check request failed')
      setQueryFailed(true)
    } finally {
      setPending(false)
    }
  }

  // About says three things, centred, no list: who (icon, name, tagline), which version (with its release notes), and the
  // two things to do (check for updates, star). The update status reads under the buttons; the downloaded update turns the
  // check into the primary "restart to install" in place.
  return (
    <SettingsPage>
      <div className="gg-about">
        {/* @@@1323-m6 图标 76/20 是品牌资产的固定几何(#2964 e2e 钉死 76×76),不进入通用头像/圆角梯。 */}
        <img src={brandLogo(own) ?? APP_ICON_URL} alt={t('about.iconAlt')} draggable={false} className="gg-about-icon" style={{ width: 76, height: 76, borderRadius: 20 }} />
        <div className="gg-about-brand">{t('about.brand')}</div>
        <div className="gg-about-text">{t('about.tagline')}</div>
        <div className="gg-about-version">
          {live.state !== 'error' && <span className="gg-about-text">{t('about.currentVersion')} <span className="whitespace-nowrap">{version ?? <Unknown className="w-12" />}</span></span>}
          {/* @@@5813 更新说明在网站上那一页:装完新版第一次打开时会自己带他去一次,这里是随时回头再看的入口(product spec)。
              常驻 —— ❌ 不因为「这次没取到」把入口藏掉,那样用户会以为咕咕没这功能。没有网站的构建(siteOrigin.ts)没有这一页,
              入口也就不出。 */}
          {siteOrigin() && <Button variant="ghost" size="sm" data-testid="about-release-notes" className="gg-about-link"
            onClick={() => window.dispatchEvent(new CustomEvent(UI_EVENTS.openReleaseNotes))}>
            {t('about.releaseNotes')}
            <ChevronRight size={14} aria-hidden="true" />
          </Button>}
        </div>
        <div className="gg-about-actions">
          {showUpdates && (reading.state === 'unknown' ? (
            <Unknown className="h-7 w-28" />
          ) : updateStatus?.status === 'downloaded' ? (
            <Button variant="primary" size="sm" onClick={() => { void platform.installUpdate() }}>{t('about.restartToInstall')}</Button>
          ) : updateStatus?.status === 'available' ? (
            <Button variant="primary" size="sm" disabled={pending === true || pending === updateStatus} onClick={() => {
              setPending(updateStatus)
              setQueryFailed(false)
              void platform.downloadUpdate().catch(() => { setPending(false); setQueryFailed(true) })
            }}>{t('shell.update.download', { ns: 'main' })}</Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={handleCheckForUpdates} disabled={pending === true || updateStatus?.status === 'downloading'}>
              {pending === true ? t('about.checking') : t('about.checkUpdates')}
            </Button>
          ))}
          {!own && <Button variant="secondary" size="sm" data-testid="about-github-star" onClick={() => openExternalLinkInBrowser(GUGU_REPO_URL)}>
            <Star size={16} aria-hidden="true" />
            {t('about.githubStar')}
          </Button>}
        </div>
        {updateMessage && <SettingsNote className="gg-about-status">{updateMessage}</SettingsNote>}
        {queryFailed && updateStatus?.status !== 'error' && <SettingsNote className="gg-about-status">{t('shell.update.errorFallback', { ns: 'main' })}</SettingsNote>}
        <SettingsNote className="gg-about-credit">
          <Trans
            i18nKey="about.iconAttribution"
            ns="settings"
            components={{ iconSet: <a href="https://github.com/480-Design/Solar-Icon-Set" target="_blank" rel="noreferrer" className="gg-about-credit-link" /> }}
          />
        </SettingsNote>
      </div>
    </SettingsPage>
  )
}
