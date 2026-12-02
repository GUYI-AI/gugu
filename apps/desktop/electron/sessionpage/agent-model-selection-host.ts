import {
  catalogEngineIdForAgent,
  engineIdForAgentType,
  findLocalAgentByUserId,
  setLocalAgentModelSelection,
  type AgentModelSelection,
  type RuntimeAuthProvider,
} from '@gugu/core'
import { hostText } from '../../shared/host-localization'
import { hostCopy } from '../host-locale-store'
import { assertAgentModelSelectionOpen } from '../model-access'
import type { SessionpageLocalDeliveryRouter } from './session-injection'
import { heldPlatformModelForSession } from './sessionpage-platform-model'

export function createAgentModelSelectionHost({
  currentAuthProvider, getSessionpageLocalDelivery, loadEmdashBridge,
}: {
  currentAuthProvider: () => RuntimeAuthProvider | null
  getSessionpageLocalDelivery: () => Pick<SessionpageLocalDeliveryRouter, 'sessionIdForAgent'>
  loadEmdashBridge: () => Pick<typeof import('./emdash-main-bridge'), 'applyEmdashSessionModelSelection'> | null
}) {
  /**
   * #5276 设备命令 `agent.set_model` 的宿主实现：校验（与目录、协议、引擎一致）→ 落本地 agent cache
   * （下次 spawn 用）→ 该 agent 此刻有活会话就当场应用（热切 / 重开续上）。三步顺序固定：校验不过
   * 什么都不写；活会话应用失败时本地默认已落下，如实回报 `next-session` 之外的失败原话 —— ❌ 不把
   * 「默认改了、活会话没换」报成成功。
   */
  return async function applyAgentModelSelectionOnDevice(input: {
    agentUserId: string
    engineId: string | null
    selection: AgentModelSelection
  }): Promise<{ applied: 'hot' | 'reload' | 'next-session'; warning?: string; nativeSession?: 'preserved' | 'replaced' | 'route-switched' }> {
    const localAgent = await findLocalAgentByUserId(input.agentUserId, process.env)
    if (!localAgent) throw new Error(hostCopy().hostErrors.agentNotOnDevice)
    const engineId = catalogEngineIdForAgent(localAgent, engineIdForAgentType) ?? input.engineId
    await assertAgentModelSelectionOpen({ authProvider: currentAuthProvider(), engineId, selection: input.selection })
    await setLocalAgentModelSelection(input.agentUserId, input.selection, process.env)

    let sessionId: string | null = null
    try {
      sessionId = getSessionpageLocalDelivery().sessionIdForAgent(input.agentUserId)
    } catch (error) {
      // 交接窗口里的结构歧义（两个认领者）：默认已落下，活会话这一步说不清该动哪条 —— 响亮报，❌ 不猜。
      throw new Error(hostText(hostCopy().hostErrors.modelSessionUnknown, { detail: error instanceof Error ? error.message : String(error) }))
    }
    if (!sessionId) return { applied: 'next-session' }
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error(hostCopy().hostErrors.modelRuntimeUnavailable)
    const outcome = await emdash.applyEmdashSessionModelSelection({
      sessionId,
      selection: input.selection,
      runningOn: heldPlatformModelForSession(sessionId) ? 'platform' : 'own',
    })
    return outcome
  }
}
