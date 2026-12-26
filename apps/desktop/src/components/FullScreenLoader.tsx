import { useTranslation } from 'react-i18next'
import { useLayoutEffect, useSyncExternalStore } from 'react'
import { usePageWaitHold } from '@/lib/loading/pageWaitHold'
import { retainStartupMotion, hasStartupMotion, subscribeStartupMotion } from '@/lib/startup-motion'

/**
 * 冷启动那一屏 —— 会话恢复期（`session.status === 'boot-restoring'`）挡在主界面前的整屏。
 *
 * Startup continues the same wordmark animation which HTML already started.
 * 字标不在时按住整屏等待的那一个加载态（@@@one-page-wait）；消息、局部与文件加载不增加品牌标识。
 */
export function FullScreenLoader({ showLogo = true }: { showLogo?: boolean }) {
  const { t } = useTranslation('main')
  const active = useSyncExternalStore(subscribeStartupMotion, hasStartupMotion, () => false)
  const continuingStartup = showLogo && active
  useLayoutEffect(() => continuingStartup ? retainStartupMotion() : undefined, [continuingStartup])
  usePageWaitHold(!continuingStartup)

  return (
    <main
      data-testid="full-screen-loader"
      aria-label={t('shell.loading')}
      aria-busy="true"
      style={{ minHeight: '100vh', background: 'var(--bg)' }}
    />
  )
}
