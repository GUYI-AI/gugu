// 那台机器上有哪些智能体:读同一份跨机器的会话目录(桌面侧栏和手机都用它),子会话不单列。
// 这台机器常常睡着:没有它此刻的列表时照它自己上报过的那份(deviceSessionsOf),❌ 说「还没有」。
import { useSyncExternalStore } from 'react'
import { deviceSessionsOf, liveDeviceSessions, subscribeDeviceSessions, useDirectoryDevices, usePhoneSessionDirectory } from '@/session/renderer/lib/remote-sessions/session-directory'

export function useAgentsOn(deviceId: string | null) {
  // 手机上这份目录要有人要才去读。
  usePhoneSessionDirectory()
  const directory = useSyncExternalStore(subscribeDeviceSessions, liveDeviceSessions)
  const device = useDirectoryDevices().find((one) => one.device_id === deviceId)
  const result = device && deviceSessionsOf(device, directory)
  return {
    agents: (result?.sessions ?? []).filter(session => session.agent && !session.parentConversationId),
    partial: !result || !result.hostOnline || result.loading || result.cached || !!result.error,
  }
}

export type AgentOnComputer = ReturnType<typeof useAgentsOn>['agents'][number]
