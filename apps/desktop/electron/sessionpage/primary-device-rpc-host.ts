import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { MESSAGE_PREVIEW_EVENT } from '@gugu/session-core/session-record/message-preview'
import type { createDesktopFileAccess } from '../desktopFileAccess'
import { screenOf } from '../../shared/device-kind'
import type { DeviceActionsRuntime } from '../device-actions/runtime'
import type { OpenTopicPublisher } from '../device-rpc-responder'
import { createLogger } from '../lib/logger'
import { passwordWindowRelayHandlers } from '../password-vault/window-relay'
import { serverUpdateRpcHandlers } from '../server/server-updater'
import { emdashAgentRegistry } from './emdash-agent-registry'
import { readSessionpageOpenTarget } from './sessionpage-agent-mapping'

type DeviceRpcBridge = Pick<typeof import('./emdash-main-bridge'), 'createSessionpageSessionDeviceRpcHandlers' | 'passwordBetaRemoteHandlers'>
type MessagePreviewHostDeps = NonNullable<NonNullable<Parameters<DeviceRpcBridge['createSessionpageSessionDeviceRpcHandlers']>[0]>['preview']>

function messagePreviewHostDeps({ openTopicPublisher }: {
  openTopicPublisher: OpenTopicPublisher
}): MessagePreviewHostDeps {
  const previewLog = createLogger('sessionpage/message-preview')
  return {
    // agent → 会话与「打开会话页」同一映射。
    resolveSessionId: async (agentId) =>
      (await readSessionpageOpenTarget(agentId))?.sessionId ??
      emdashAgentRegistry.boundSessionIdByAgent(agentId),
    openPublisher: (topic) => openTopicPublisher(topic, MESSAGE_PREVIEW_EVENT),
    warn: (message, meta) => previewLog.warn(meta ?? {}, message),
  }
}

export function createPrimaryDeviceRpcHost({
  loadEmdashBridge, deviceActionsRuntime, tunnelRpcHandlers, desktopFiles, recordings, voiceCallRpc,
}: {
  loadEmdashBridge: () => DeviceRpcBridge | null
  deviceActionsRuntime: () => Pick<DeviceActionsRuntime, 'rpcHandlers'>
  tunnelRpcHandlers: () => DeviceRpcHandlers
  voiceCallRpc: DeviceRpcHandlers
  desktopFiles: Pick<ReturnType<typeof createDesktopFileAccess>, 'handlers'>
  recordings: DeviceRpcHandlers
}) {
  /** The tables still open: shutting down closes what they hold for other computers (watched pictures, previews). */
  const open = new Set<() => void>()
  let stopped = false
  /**
   * 主账号这台机器的设备 RPC 处理表:咕咕云频道(createDesktopDeviceRpcSubscription)与 SSH 设备连接
   * (server/device-link-host.ts)共用这一份 —— 两条通道只差字节走哪。
   */
  function createPrimaryDeviceRpcHandlers(io?: { openTopicPublisher: OpenTopicPublisher }) {
    if (stopped) throw new Error('Device RPC handlers are shut down')
    // 桥拿不到 = 会话页后端没起来 ⇒ 响亮失败。❌ 别退回一个空 handler 集:
    // 那会让手机端「正在读取会话…」永远转下去,而日志里一个字都没有。
    const bridge = loadEmdashBridge()
    if (!bridge) throw new Error('任务页桥未加载,设备 RPC 的会话处理器装不上')
    // MessagePreview(#6357)只挂咕咕云频道:它往 realtime topic 推,SSH 设备连接没有这条路。
    const session = bridge.createSessionpageSessionDeviceRpcHandlers(io ? { preview: messagePreviewHostDeps(io) } : undefined)
    const dispose = () => { if (open.delete(dispose)) session.dispose() }
    open.add(dispose)
    const base = { ...session, dispose }
    // #7199 第二步:别的机器上的 agent 调这台电脑的单个动作(请执行 / 结果收到)。
    // 「本机送」(#2481): the account's servers ask the desktop that keeps the vault. A server has no vault to answer from;
    // a computer's account process has it in its window (window-relay.ts).
    const screen = screenOf()
    const passwords = screen === 'none' ? {}
      : screen === 'window' ? passwordWindowRelayHandlers() : bridge.passwordBetaRemoteHandlers()
    return { ...base, handlers: { ...base.handlers, ...serverUpdateRpcHandlers(), ...deviceActionsRuntime().rpcHandlers(), ...tunnelRpcHandlers(), ...desktopFiles.handlers(io ? 'realtime' : 'ssh'), ...recordings, ...passwords, ...(io ? voiceCallRpc : {}) } }
  }
  return Object.assign(createPrimaryDeviceRpcHandlers, {
    dispose() { stopped = true; for (const close of [...open]) close() },
  })
}
