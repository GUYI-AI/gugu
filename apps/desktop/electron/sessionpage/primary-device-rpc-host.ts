import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { PASSWORD_SAVE_CARD_RPC } from '@gugu/core/shared/passwordCardCipher'
import { MESSAGE_PREVIEW_EVENT } from '@gugu/session-core/session-record/message-preview'
import { deviceKind, isDesktopAccountProcess } from '../../shared/device-kind'
import type { createDesktopFileAccess } from '../desktopFileAccess'
import type { DeviceActionsRuntime } from '../device-actions/runtime'
import { windowDeviceRpc } from '../device-actions/window-relay'
import type { OpenTopicPublisher } from '../device-rpc-responder'
import { createLogger } from '../lib/logger'
import type { createProjectionDeviceRuntime } from '../projection-device-runtime'
import { PASSWORD_AGENT_RPC } from '../password-vault/server-delivery'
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
  loadEmdashBridge, projectionDeviceRuntime, deviceActionsRuntime, tunnelRpcHandlers, desktopFiles, recordings, voiceCallRpc,
}: {
  loadEmdashBridge: () => DeviceRpcBridge | null
  projectionDeviceRuntime: Pick<ReturnType<typeof createProjectionDeviceRuntime>, 'track' | 'options'>
  deviceActionsRuntime: () => Pick<DeviceActionsRuntime, 'rpcHandlers'>
  tunnelRpcHandlers: () => DeviceRpcHandlers
  voiceCallRpc: DeviceRpcHandlers
  desktopFiles: Pick<ReturnType<typeof createDesktopFileAccess>, 'handlers'>
  recordings: DeviceRpcHandlers
}) {
  /**
   * 主账号这台机器的设备 RPC 处理表:咕咕云频道(createDesktopDeviceRpcSubscription)与 SSH 设备连接
   * (server/device-link-host.ts)共用这一份 —— 两条通道只差字节走哪。
   */
  return function createPrimaryDeviceRpcHandlers(io?: { openTopicPublisher: OpenTopicPublisher }) {
    // 桥拿不到 = 会话页后端没起来 ⇒ 响亮失败。❌ 别退回一个空 handler 集:
    // 那会让手机端「正在读取会话…」永远转下去,而日志里一个字都没有。
    const bridge = loadEmdashBridge()
    if (!bridge) throw new Error('任务页桥未加载,设备 RPC 的会话处理器装不上')
    // MessagePreview(#6357)只挂咕咕云频道:它往 realtime topic 推,SSH 设备连接没有这条路。
    const base = projectionDeviceRuntime.track(bridge.createSessionpageSessionDeviceRpcHandlers(io
      ? { preview: messagePreviewHostDeps(io), projection: projectionDeviceRuntime.options } : undefined))
    // #7199 第二步:别的机器上的 agent 调这台电脑的单个动作(请执行 / 结果收到)。
    // 「本机送」(#2481): the account's servers ask the desktop that keeps the vault. A server has no vault to answer
    // from; the desktop's account process hands the request to the window, which keeps it.
    const passwords = isDesktopAccountProcess() ? windowDeviceRpc([PASSWORD_AGENT_RPC, PASSWORD_SAVE_CARD_RPC])
      : deviceKind() === 'server' ? {} : bridge.passwordBetaRemoteHandlers()
    return { ...base, handlers: { ...base.handlers, ...serverUpdateRpcHandlers(), ...deviceActionsRuntime().rpcHandlers(), ...tunnelRpcHandlers(), ...desktopFiles.handlers(io ? 'realtime' : 'ssh'), ...recordings, ...passwords, ...(io ? voiceCallRpc : {}) } }
  }
}
