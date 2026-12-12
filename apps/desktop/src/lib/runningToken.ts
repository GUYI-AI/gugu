import type { AgentRunningStateKey } from './agents/agentRunningVerb'

export interface RunningToken {
  id: string
  name: string
  avatarUrl: string | null
  avatarSeed: string
  /** Stable semantic key; visible copy is resolved here against the current locale. */
  stateKey: AgentRunningStateKey
  /** 本回合工具调用次数；DM=liveStream.toolCount，群聊=近 5 分钟 actions.length（近似）；0=不显计数行。 */
  toolCount: number
  lastActiveAt: string | null
  /** The viewer owns this agent: +N groups its panel into Mine / Others. */
  mine?: boolean
}
