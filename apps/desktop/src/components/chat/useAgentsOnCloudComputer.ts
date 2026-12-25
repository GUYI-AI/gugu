import { useMemo, useSyncExternalStore } from 'react'
import type { CloudComputerPresence } from '@gugu/core/shared/types/deviceHost'
import type { AgentStatusPresentation } from '@gugu/core/shared/agentStatusPresentation'
import type { AgentDisplayStatus, Device } from '@gugu/core/shared/types/chat'
import { displayStatusOf } from '@gugu/core/shared/ui/agentConversationStatusModels'
import { readIdentityDirectoryBridge, type ProfileDirectorySnapshot } from '@/lib/identityDirectoryBridge'
import { directoryDevices, subscribeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { useKnownBots } from './useGroupBots'

type ReclaimedAgents = ReadonlyMap<string, Exclude<CloudComputerPresence, 'awake'>>

// 逐行调用(通讯录两张列表、@ 候选、成员列表都一行一次):读的是外部 store(身份目录给「agent 住哪台」、设备目录给
// 「那台睡没睡」),❌ 通讯录 / 设备 context —— 那两份每次心跳、每次改名都换,读它们的每一行就跟着全列重画。
// 派生只在内容变了时才换引用:心跳翻了 last_seen、别的 agent 改了名,收回着的那几位没变,就还是上一份,一行也不叫醒。
const noReclaimed: ReclaimedAgents = new Map()
let reclaimedInputs: [ProfileDirectorySnapshot | null, readonly Device[]] | null = null
let reclaimed: ReclaimedAgents = noReclaimed

function reclaimedAgents(): ReclaimedAgents {
  // Where an agent lives is its profile cell's device_id (only agents have one).
  const profiles = readIdentityDirectoryBridge()?.getProfiles() ?? null
  const devices = directoryDevices()
  if (reclaimedInputs && reclaimedInputs[0] === profiles && reclaimedInputs[1] === devices) return reclaimed
  reclaimedInputs = [profiles, devices]
  const byDevice = new Map<string, Exclude<CloudComputerPresence, 'awake'>>()
  for (const device of devices) {
    if (device.cloud_computer === 'asleep' || device.cloud_computer === 'waking') byDevice.set(device.device_id, device.cloud_computer)
  }
  const out = new Map<string, Exclude<CloudComputerPresence, 'awake'>>()
  for (const profile of byDevice.size === 0 || !profiles ? [] : Object.values(profiles)) {
    const presence = profile.device_id ? byDevice.get(profile.device_id) : undefined
    if (presence) out.set(profile.id, presence)
  }
  const same = out.size === reclaimed.size && [...out].every(([id, presence]) => reclaimed.get(id) === presence)
  if (!same) reclaimed = out.size === 0 ? noReclaimed : out
  return reclaimed
}

function subscribeReclaimed(listener: () => void): () => void {
  const offIdentities = readIdentityDirectoryBridge()?.subscribe(listener)
  const offDevices = subscribeDeviceSessions(listener)
  return () => { offIdentities?.(); offDevices() }
}

/**
 * #7199 自己的哪些 agent 在一台没醒着的云电脑上(agent id → 休眠中 / 正在唤醒)。它们读数是离线,但 ❌ 说「不在线」,
 * 也 ❌ 说「在休息」(owner 10-17:Agent 没有休息这回事)—— 消息照收,宿主有事自己醒。群里 @ 它时据此不出离线提示。
 */
function useAgentsOnCloudComputer(): ReclaimedAgents {
  return useSyncExternalStore(subscribeReclaimed, reclaimedAgents, () => noReclaimed)
}

/**
 * #7199 画状态前过的唯一一道映射(读数、可达模型、回收与计费都不动)。读数是「不在线」,可它住的是自己那台闲时收回着的
 * 云端宿主(管家说 asleep / waking、没报错):发给它的消息照收 —— 排一条 agent.deliver,管家见待领命令就叫醒宿主
 * (同 core `deviceAcceptsWork`:云电脑休眠中 ≠ 离线)。所以 ❌ 画睡团、❌ 说「不在线」,也 ❌ 说「在线」(宿主此刻
 * 确实没起来):不画状态 —— 头像是本体、不出状态字。出错时管家报 error、叫醒被拒时(管家仍说 asleep)由
 * lib/cloudComputer 的 wakeRefusals 摘掉那一行的 cloud_computer,都不再算收回着,照读数如实说;
 * 别人的 agent 住哪管家不告诉我们,照读数说。只用于画头像 / 写状态字;能不能发、提醒、在跑照旧读原读数。
 */
export function useShownAgentStatus() {
  const reclaimed = useAgentsOnCloudComputer()
  const bots = useKnownBots()
  return useMemo(() => {
    // gugu-dev#2745 A group bot runs elsewhere and polls: its reading is no presence, so none is drawn.
    const quiet = (agentUserId: string | null | undefined, status: AgentDisplayStatus | null | undefined) =>
      !!agentUserId && ((status === 'offline' && reclaimed.has(agentUserId)) || bots.has(agentUserId))
    return {
      status: (agentUserId: string | null | undefined, status: AgentDisplayStatus | null | undefined): AgentDisplayStatus | undefined =>
        quiet(agentUserId, status) ? undefined : status ?? undefined,
      presentation: (agentUserId: string | null | undefined, presentation: AgentStatusPresentation | null | undefined): AgentStatusPresentation | null =>
        presentation && !quiet(agentUserId, displayStatusOf(presentation.tone)) ? presentation : null,
      /** 按 id 直接取读数的那一份(成员资料表):收回着的那几位缺席 = 不画。❌ 喂给缺席即「确认中」的(groupAgentDisplayStatus)。 */
      statuses: (statuses: Readonly<Record<string, AgentDisplayStatus>>): Record<string, AgentDisplayStatus> =>
        Object.fromEntries(Object.entries(statuses).filter(([agentUserId, status]) => !quiet(agentUserId, status))),
    }
  }, [reclaimed, bots])
}
export type ShownAgentStatus = ReturnType<typeof useShownAgentStatus>
