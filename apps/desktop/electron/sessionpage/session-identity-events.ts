import type { EventDefinition } from '../../src/session/shared/lib/ipc/events'
import { sessionpageAgentProvisionedEvent, sessionpageBirthGroupJoinEvent } from '../../src/session/shared/lib/ipc/sessionpage-identity-contract'
import { createLogger } from '../lib/logger'
import { tellAgentItWasRenamed, type AgentRenamed } from './agent-rename-notice'
import { onSessionpageAgentProvisioned } from './emdash-agent-provisioning'
import type { SessionpageLocalDeliveryRouter } from './session-injection'
import { onSessionpageBirthGroupJoin } from './sessionpage-birth-group-join'
import { sessionpageRenameAnnouncement, type SessionpageAgentNameTaken } from './sessionpage-rename-announcement'

type EmdashBridgeModule = typeof import('./emdash-main-bridge')

export function installSessionIdentityEvents({
  sendToWindow, emdashBridge, loadEmdashBridge, getSessionpageLocalDelivery, onSessionpageSessionLive,
}: {
  sendToWindow: (channel: string, payload: object) => void
  emdashBridge: () => Pick<EmdashBridgeModule, 'broadcastDeviceSessionHostEvent'> | null
  loadEmdashBridge: () => Pick<EmdashBridgeModule, 'announceEmdashSession'> | null
  getSessionpageLocalDelivery: () => Pick<SessionpageLocalDeliveryRouter, 'injectForAgent'>
  onSessionpageSessionLive: (agentUserId: string, sessionId: string) => void
}) {
  // 身份是会话启动后**才**到位的(云端 provision + roster 落盘),任务一创建就已渲染 → 分享入口第一次查必然是 null,
  // 所以一落地就播一次(❌ 轮询)。播给本机窗口,也播给经设备连接看着这台机器的别的电脑(#6264:server 上只有后者)。
  // 载荷形状由事件定义钉住(会话页按 conversationId 认领),❌ 原样转主进程自己那份事件(那边叫 sessionId)。
  function sendSessionpageIdentityEvent<T extends object>(event: EventDefinition<T>, payload: T): void {
    sendToWindow(event.name, payload)
    emdashBridge()?.broadcastDeviceSessionHostEvent(event.name, payload)
  }

  onSessionpageAgentProvisioned((event) => {
    sendSessionpageIdentityEvent(sessionpageAgentProvisionedEvent, {
      conversationId: event.sessionId,
      agentUserId: event.agentUserId,
      displayName: event.displayName,
    })
    // #6396 会话起来时的名字在登记时已经用过 ⇒ 服务端登记成了下一个。侧栏靠上面那条事件换名;
    // 对话里那一行告知在这里画。agent 不另行告知:名字不在它的上下文里,要知道就调 profile_whoami(#6490)。
    if (event.renamedFrom) announceSessionpageAgentRename({ ...event, previousName: event.renamedFrom })
    // S2b 读者触发③(身份就绪):可投递 = 身份就绪 + 各腿登记好,两个边界各踢一次,后到的那一次投得出去。
    // 各腿的登记点另踢(ACP:运行时启动成功;PTY:registerLive;codex:threadId;claude:tools/list)。
    onSessionpageSessionLive(event.agentUserId, event.sessionId)
  })

  // A born-in-chat join that failed (or a retry that settled it): the session page shows it as a condition with a retry.
  onSessionpageBirthGroupJoin(({ sessionId, join }) => {
    sendSessionpageIdentityEvent(sessionpageBirthGroupJoinEvent, { conversationId: sessionId, join })
  })

  /** #6396 在这条会话的对话里画「名字已被占用」那一行(见 sessionpage-rename-announcement.ts)。递不到只记一笔:名字本身已经换好了。 */
  function announceSessionpageAgentRename(rename: SessionpageAgentNameTaken): void {
    const emdash = loadEmdashBridge()
    if (!emdash) return
    void emdash.announceEmdashSession(sessionpageRenameAnnouncement(rename))
      .then(({ delivered }) => {
        createLogger('sessionpage/provision').info(
          { sessionId: rename.sessionId, from: rename.previousName, to: rename.displayName, delivered },
          '#6396 agent rename announced to its session',
        )
      })
      .catch((error: unknown) => {
        createLogger('sessionpage/provision').warn(
          { sessionId: rename.sessionId, error: error instanceof Error ? error.message : String(error) },
          '#6396 agent rename could not be announced to its session',
        )
      })
  }

  /** #6593 主人改了 agent 的名字 ⇒ 告诉它自己的会话(见 agent-rename-notice.ts)。递不到只记一笔:名字本身已经改好了。 */
  function tellRenamedAgentsSession(rename: AgentRenamed): void {
    void tellAgentItWasRenamed(getSessionpageLocalDelivery(), rename)
      .then((verdict) => {
        createLogger('sessionpage/provision').info(
          { agentUserId: rename.agentUserId, to: rename.displayName, verdict },
          '#6593 agent rename told to its session',
        )
      })
      .catch((error: unknown) => {
        createLogger('sessionpage/provision').warn(
          { agentUserId: rename.agentUserId, error: error instanceof Error ? error.message : String(error) },
          '#6593 agent rename could not be told to its session',
        )
      })
  }

  return { tellRenamedAgentsSession }
}
