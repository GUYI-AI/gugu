import { useEffect, useMemo } from 'react'
import { onRateLimited } from '@gugu/core/shared/backendFetch'
import { useTranslation } from 'react-i18next'
import { i18n } from '../i18n/runtime'
import { notify } from '../lib/notices'
import { NoticeHost } from './NoticeHost'
import { ToastContext, type ToastType } from './toastContext'

/**
 * 主 app 沿用的入口:`toast(message, type)` 不变(130 多处调用不动),但不再自己画 ——
 * 一律交给 lib/notices,落到 `<NoticeHost/>` 那一个提示条上(#137)。
 * 档位与停留时长在 notices / toastTiers 里,关闭钮由 NoticeHost 统一给,❌ 别在这里再抄一份(#4891)。
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation('common')
  const value = useMemo(
    () => ({
      toast: (message: string, type: ToastType = 'info', description?: string) => {
        notify({ title: message, description, tier: type })
      },
    }),
    []
  )
  // The one sentence for a refused request (`@@@backend-fetch`); the same key keeps it to one on screen.
  useEffect(() => onRateLimited((seconds) => {
    notify({ key: 'rate-limited', tier: 'warning', title: () => i18n.t('common:toast.rateLimited', { seconds }) })
  }), [])
  return (
    <ToastContext.Provider value={value}>
      {/* 排在子树前面:它的订阅要比子组件挂载时发的第一条提示先就位(effect 按兄弟顺序跑)。 */}
      <NoticeHost closeLabel={t('toast.dismiss')} />
      {children}
    </ToastContext.Provider>
  )
}
