// R2 — 修订流在广播之外的拉取时机:回到前台 / 页面可见 / 联网 / 系统唤醒(重新订上频道时 runtime 自己拉)。
// 恢复信号让 runtime 从第一档重新退避；普通推送提示保留当前退避。
// 没有定时拉:消息走会话频道,流水上只剩非消息事件,它们等下一次前台 / 联网 / 重订(delivery contract 6.1)。

import { platform } from '../../platform'
import { rendererLogger } from '../log'

const reconcileLog = rendererLogger('chat/account-revision-reconcile')

type Unsubscribe = () => void

interface RevisionReconcileSignals {
  /** 页面从隐藏变为可见。 */
  onVisible(listener: () => void): Unsubscribe
  /** 网络恢复。 */
  onOnline(listener: () => void): Unsubscribe
  /** 应用回到前台:桌面端 = 窗口聚焦 + 系统从睡眠唤醒(main 的 powerMonitor.resume);移动端 = App resume。 */
  onForeground(listener: () => void): Unsubscribe
}

function watchRevisionReconcile(
  wake: () => void,
  signals: RevisionReconcileSignals,
): Unsubscribe {
  const stops = [signals.onVisible(wake), signals.onOnline(wake), signals.onForeground(wake)]
  return () => { for (const stop of stops) stop() }
}

function rendererReconcileSignals(): RevisionReconcileSignals {
  return {
    onVisible: (listener) => {
      const onChange = () => { if (document.visibilityState === 'visible') listener() }
      document.addEventListener('visibilitychange', onChange)
      return () => document.removeEventListener('visibilitychange', onChange)
    },
    onOnline: (listener) => {
      window.addEventListener('online', listener)
      return () => window.removeEventListener('online', listener)
    },
    onForeground: (listener) => platform.subscribeAppForeground(listener, (error) => {
      reconcileLog.error({ error }, 'app foreground subscription failed')
    }),
  }
}

/** The renderer's reconcile beat (visible / online / foreground). */
export function watchRendererRevisionReconcile(resume: () => void, wake: () => void): Unsubscribe {
  const stop = watchRevisionReconcile(resume, rendererReconcileSignals())
  window.addEventListener('gugu:ios-push-reconcile', wake)
  return () => { stop(); window.removeEventListener('gugu:ios-push-reconcile', wake) }
}
