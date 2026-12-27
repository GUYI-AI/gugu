import { app } from 'electron'
import { createLogger } from './lib/logger'
import { createSessionpagePlatformHooks, type SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import {
  configurePlatformCredentialRefusalSink,
  configurePlatformMembershipListener,
  configurePlatformRelayPersistence,
  keepCustomModelForwarder,
} from './sessionpage/sessionpage-platform-model'
import { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
import {
  createReconcileSessionpagePlatformOnResume,
  sessionpagePlatformHooksOptions,
  sessionpagePlatformRecoveryOptions,
  type SessionpagePlatformHooksOptionsDeps,
  type SessionpagePlatformRecoveryOptionsDeps,
} from './sessionpage-platform-recovery-host'
import { platformMembershipChangedEvent } from '../src/session/shared/core/agents/platform-model'

type PlatformBootDeps = SessionpagePlatformHooksOptionsDeps & SessionpagePlatformRecoveryOptionsDeps & {
  setHooks: (hooks: SessionpagePlatformHooks) => void
  setRecovery: (recovery: SessionpagePlatformRecoveryCoordinator) => void
}

export function installSessionpagePlatformRecovery(deps: PlatformBootDeps) {
  const { loadEmdashBridge, setHooks, setRecovery } = deps
  // @@@task-shell-port (#5057) 平台钩子与无头宿主共用；独留桌面曾让网页版静默缺整层。
  // #6264 端口、口令和会话行留在账号数据目录，宿主重启后终端仍可恢复。
  const relayLog = createLogger('stable-endpoint')
  configurePlatformRelayPersistence({
    dataDir: app.getPath('userData'),
    log: {
      info: (message, fields) => relayLog.info(fields ?? {}, message),
      warn: (message, fields) => relayLog.warn(fields ?? {}, message),
    },
  })
  keepCustomModelForwarder(app.getPath('userData'))
  // 取票拒绝时先把原因发给正在运行的会话，文案跟随宿主当前语言。
  // #7103 Hand a refusal to the active session turn before the harness is answered: ours (no ticket) or the gateway's.
  configurePlatformCredentialRefusalSink((sessionId, refusal) => loadEmdashBridge()?.announceEmdashSession(
    refusal && 'gatewayBody' in refusal ? { sessionId, gatewayRefusal: refusal.gatewayBody } : { sessionId, credentialRefusal: refusal },
  ) ?? Promise.resolve())
  // #7056 会员中途到期:续期发现这条会话的模型被收掉了 ⇒ 告诉任务页,它刷新目录、在下一轮之前停下说清。
  configurePlatformMembershipListener((change) => {
    loadEmdashBridge()?.emitSessionHostEvent(platformMembershipChangedEvent, change)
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
