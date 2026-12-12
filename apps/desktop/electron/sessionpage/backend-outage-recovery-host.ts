import { subscribeBackendRecovered } from '@gugu/core/cloud/backendReachability'
import { createLogger } from '../lib/logger'
import { clearPlatformIssueBackoff } from './sessionpage-platform-model'

type SessionLife = Pick<ReturnType<typeof import('./emdash-main-bridge').sessionLife>, 'startAfterOutage'>

// 后端答上后，清取票退避，再按与手动重试相同的路径重启失败的会话。无窗口的宿主也走这里。
export function installSessionBackendRecovery(readSessionLife: () => SessionLife | null): void {
  subscribeBackendRecovered(() => {
    const sessionLife = readSessionLife()
    if (!sessionLife) return
    const started = sessionLife.startAfterOutage(clearPlatformIssueBackoff)
    if (started.length) createLogger('session-life').info({ started }, 'backend recovered; restarting failed sessions')
  })
}
