// 那台机器上有哪些智能体:读同一份跨机器的会话目录(桌面侧栏和手机都用它),子会话不单列。
import { useSyncExternalStore } from 'react'
import { liveDeviceSessions, subscribeDeviceSessions, usePhoneSessionDirectory } from '@/session/renderer/lib/remote-sessions/session-directory'

export function useAgentsOn(deviceId: string | null) {
  // 手机上这份目录要有人要才去读。
  usePhoneSessionDirectory()
  const directory = useSyncExternalStore(subscribeDeviceSessions, liveDeviceSessions)
  return (deviceId ? directory[deviceId]?.sessions ?? [] : []).filter((session) => session.agent && !session.parentConversationId)
}

export type AgentOnComputer = ReturnType<typeof useAgentsOn>[number]
