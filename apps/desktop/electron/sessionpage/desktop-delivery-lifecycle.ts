import type { BrowserWindow } from 'electron'
import { createLogger } from '../lib/logger'
import { agentStatusFeed } from './agent-status-feed'
import { claudeSessionDelivery } from './claude-session-delivery'
import { codexAppServerRegistry } from './codex-app-server-delivery'
import { droidDaemonSessionDelivery } from './droid-daemon-session-delivery'
import type { createSessionInboxHost } from './inbox-host'
import { createLocalSessionDeliveryBridge, withSessionLiveInboxKick } from './local-session-delivery'
import { opencodeServeAttachSessionDelivery } from './opencode-serve-attach-delivery'

type InboxHost = ReturnType<typeof createSessionInboxHost>
type DeliveryBridge = Pick<typeof import('./emdash-main-bridge'), 'setLocalSessionDeliveryBridge' | 'markDeliveryLive' | 'failDeliveryLive'>

export function installLocalSessionLiveHooks(emdash: DeliveryBridge, onSessionpageSessionLive: InboxHost['onSessionpageSessionLive']): void {
  // Install the shared PTY registry before rehydration so the host sees live/offline bindings.
  // PTY and main are separate bundles; the ordinary Contacts router needs the live registration and actual provider callback from this shared bridge.
  // These hooks are a terminal channel's real edges: session-life's channel stage waits for them, not for the inbox kicks.
  const channelLive = (agentUserId: string, sessionId: string) => {
    emdash.markDeliveryLive(sessionId)
    onSessionpageSessionLive(agentUserId, sessionId)
  }
  emdash.setLocalSessionDeliveryBridge(withSessionLiveInboxKick(createLocalSessionDeliveryBridge(), channelLive))
  // S2b 读者触发③：TUI 转 live 时，九家 local-session TUI 的注入点在此刻可用。
  const onLive = ({ guguAgentUserId, sessionId }: { guguAgentUserId: string; sessionId: string }) =>
    channelLive(guguAgentUserId, sessionId)
  // #4896 If Claude never reaches tools/list before its deadline, pending deliveries get failed receipts instead of waiting indefinitely.
  // Codex becomes ready at thread ID; Claude becomes ready after gugu MCP tools/list.
  // A new Codex TUI is not deliverable at provisioned. Its registry goes live once that TUI creates and owns a threadId.
  codexAppServerRegistry.setLiveHooks({ onLive })
  // OpenCode's serve and Droid's daemon are up before their claim is published: registering is their live edge.
  opencodeServeAttachSessionDelivery.setLiveHooks({ onLive })
  droidDaemonSessionDelivery.setLiveHooks({ onLive })
  claudeSessionDelivery.setLiveHooks({
    onLive,
    onOverdue: (reg, detail) => {
      createLogger('sessionpage/deliver').error(
        { sessionId: reg.sessionId, agentUserId: reg.guguAgentUserId, ...detail },
        'claude TUI gugu MCP readiness overdue: pending deliveries to this session now fail loud',
      )
      emdash.failDeliveryLive(reg.sessionId, new Error('The agent never brought up its gugu tools, so it cannot take messages'))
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
