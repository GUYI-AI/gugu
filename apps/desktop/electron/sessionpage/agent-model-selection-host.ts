import {
  catalogEngineIdForAgent,
  engineIdForAgentType,
  findLocalAgentByUserId,
  setLocalAgentModelSelection,
  type AgentRuntimeBridge,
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
}): NonNullable<AgentRuntimeBridge['applyAgentModelSelection']> {
  // #5276 校验不过什么都不写。先保存下次启动的默认值，再切活会话；后一步失败仍回原错误。
  return async function applyAgentModelSelectionOnDevice({ agentUserId, engineId: requestedEngineId, selection }) {
    const localAgent = await findLocalAgentByUserId(agentUserId, process.env)
    if (!localAgent) throw new Error(hostCopy().hostErrors.agentNotOnDevice)
    const engineId = catalogEngineIdForAgent(localAgent, engineIdForAgentType) ?? requestedEngineId
    await assertAgentModelSelectionOpen({ authProvider: currentAuthProvider(), engineId, selection })
    await setLocalAgentModelSelection(agentUserId, selection, process.env)

    let sessionId: string | null
    try {
      sessionId = getSessionpageLocalDelivery().sessionIdForAgent(agentUserId)
    } catch (error) {
      // 交接窗口里的结构歧义（两个认领者）：默认已落下，活会话这一步说不清该动哪条 —— 响亮报，❌ 不猜。
      throw new Error(hostText(hostCopy().hostErrors.modelSessionUnknown, { detail: error instanceof Error ? error.message : String(error) }))
    }
    if (!sessionId) return { applied: 'next-session' }
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error(hostCopy().hostErrors.modelRuntimeUnavailable)
    return emdash.applyEmdashSessionModelSelection({
      sessionId,
      selection,
      runningOn: heldPlatformModelForSession(sessionId) ? 'platform' : 'own',
    })
  }
}
