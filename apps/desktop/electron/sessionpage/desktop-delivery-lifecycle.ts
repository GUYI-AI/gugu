import type { BrowserWindow } from 'electron'
import { createLogger } from '../lib/logger'
import { agentStatusFeed } from './agent-status-feed'
import { claudeSessionDelivery } from './claude-session-delivery'
import { codexAppServerRegistry } from './codex-app-server-delivery'
import type { createSessionInboxHost } from './inbox-host'
import { createLocalSessionDeliveryBridge, withSessionLiveInboxKick } from './local-session-delivery'

type InboxHost = ReturnType<typeof createSessionInboxHost>
type DeliveryBridge = Pick<typeof import('./emdash-main-bridge'), 'setLocalSessionDeliveryBridge'>

export function installLocalSessionLiveHooks(emdash: DeliveryBridge, onSessionpageSessionLive: InboxHost['onSessionpageSessionLive']): void {
  // The session-page PTY provider is a separately bundled module graph. Install the host-owned registry before
  // any persisted/session rehydration can start, so every live/offline registration is visible to the
  // ordinary Contacts delivery router immediately and carries the real provider callback back across.
  emdash.setLocalSessionDeliveryBridge(withSessionLiveInboxKick(
    createLocalSessionDeliveryBridge(),
    // S2b 读者触发③(TUI 腿转 live):九家 local-session TUI 的注入点就在这一刻可用。
    (agentUserId, sessionId) => onSessionpageSessionLive(agentUserId, sessionId),
  ))
  // codex app-server 腿的 live 转换 = 这条认领的 threadId 到位(新会话要等 TUI 把 thread 建出来,比
  // provisioned 事件晚 —— 那一脚落在「还不可投」的窗口里只是空拉,真正的就绪在这里)。
  codexAppServerRegistry.setLiveHooks({
    onLive: (reg) => onSessionpageSessionLive(reg.guguAgentUserId, reg.sessionId),
  })
  // claude rendezvous 腿的 live 转换 = 该会话的 gugu MCP 送出 tools/list(spec delivery-routing #4896);
  // 预算到点仍未就绪 ⇒ 同一条路把在等的消息推成响亮失败(读者披露行 / outbox failed 收据)。
  claudeSessionDelivery.setLiveHooks({
    onLive: (reg) => onSessionpageSessionLive(reg.guguAgentUserId, reg.sessionId),
    onOverdue: (reg, detail) => {
      createLogger('sessionpage/deliver').error(
        { sessionId: reg.sessionId, agentUserId: reg.guguAgentUserId, ...detail },
        'claude TUI gugu MCP readiness overdue: pending deliveries to this session now fail loud',
      )
      onSessionpageSessionLive(reg.guguAgentUserId, reg.sessionId, 'ready-overdue')
    },
  })
}

export function subscribeToLocalSessionStatus(
  mainWindow: () => BrowserWindow | null,
  kickInboxForAgent: InboxHost['kickInboxForAgent'],
): void {
  // 触发②(agent 停下):running→false 的转变事件踢一次读者(触发④开机扫在 boot 那里)。
  agentStatusFeed.subscribe((agentUserId, entry, previous, version) => {
    // 按 agent 的同一份条目,两个读者:聊天页的本机事件流与云端 presence(device-runtime 那条腿)。
    mainWindow()?.webContents.send('agent-status-feed', { agentUserId, entry, version })
    // agent 停下(做完、被打断、进 park)= 又收得进投递了:排着的消息现在就拉进来。
    if (entry && previous?.reading?.running && !entry.reading?.running) kickInboxForAgent(agentUserId, 'agent-stopped')
  })
}
