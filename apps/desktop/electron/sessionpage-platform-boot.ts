import { app } from 'electron'
import { createLogger } from './lib/logger'
import { createSessionpagePlatformHooks, type SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import {
  configurePlatformCredentialRefusalSink,
  configurePlatformMembershipListener,
  configurePlatformRelayPersistence,
} from './sessionpage/sessionpage-platform-model'
import { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
import {
  createReconcileSessionpagePlatformOnResume,
  sessionpagePlatformHooksOptions,
  sessionpagePlatformRecoveryOptions,
  type SessionpagePlatformHooksOptionsDeps,
  type SessionpagePlatformRecoveryOptionsDeps,
} from './sessionpage-platform-recovery-host'

type PlatformBootDeps = SessionpagePlatformHooksOptionsDeps & SessionpagePlatformRecoveryOptionsDeps & {
  setHooks: (hooks: SessionpagePlatformHooks) => void
  setRecovery: (recovery: SessionpagePlatformRecoveryCoordinator) => void
}

export function installSessionpagePlatformRecovery(deps: PlatformBootDeps) {
  const { loadEmdashBridge, mainWindow, setHooks, setRecovery } = deps
  // @@@task-shell-port (#5057) 「咕咕自营模型」那五个钩子的实现与网页版无头宿主共用一份
  // (sessionpage-platform-hooks.ts)。❌ 别把实现搬回这里:网页版就是因为实现只住在这个文件里,
  // 才整整缺了这一层,而它的缺席是静默的。
  // #6264 宿主供给凭据的终端会话活过宿主进程重启:端口、口令、会话行落在本账号数据目录(见 sessionpage-platform-model)。
  {
    const relayLog = createLogger('stable-endpoint')
    configurePlatformRelayPersistence({
      dataDir: app.getPath('userData'),
      log: {
        info: (message, fields) => relayLog.info(fields ?? {}, message),
        warn: (message, fields) => relayLog.warn(fields ?? {}, message),
      },
    })
  }
  // 会话中途签不出票时 agent 界面上那一句,跟宿主语言走(现读:用户中途切语言也跟着变)。
  // #7103 取票被咕咕拒:先把原因递进那条通用形态会话进行中的那一轮,再回 403(见 tellCredentialRefusal)。
  configurePlatformCredentialRefusalSink((sessionId, code) =>
    loadEmdashBridge()?.announceEmdashSession({ sessionId, credentialRefusal: code }) ?? Promise.resolve())
  // #7056 会员中途到期:续期发现这条会话的模型被收掉了 ⇒ 告诉任务页,它刷新目录、在下一轮之前停下说清。
  configurePlatformMembershipListener((change) => {
    mainWindow()?.webContents.send('session:platform-membership-changed', change)
  })
  const sessionpagePlatformHooks = createSessionpagePlatformHooks(sessionpagePlatformHooksOptions(deps))
  setHooks(sessionpagePlatformHooks)
  const recovery = new SessionpagePlatformRecoveryCoordinator(sessionpagePlatformRecoveryOptions(deps))
  setRecovery(recovery)
  const recoveryBridge = loadEmdashBridge()
  if (!recoveryBridge) throw new Error('任务页运行时不可用，无法安装平台恢复 gate')
  recoveryBridge.setPlatformRecoveryReadyGate((sessionId, trigger) => recovery.ensureReady(sessionId, trigger))
  return {
    sessionpagePlatformHooks,
    reconcile: createReconcileSessionpagePlatformOnResume({ sessionpagePlatformHooks, recovery }),
  }
}
