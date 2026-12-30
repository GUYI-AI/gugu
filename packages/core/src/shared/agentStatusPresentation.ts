/** Spec agent-status-vocabulary. Reachability, the host’s reading, and the viewer’s unread state
 * are independent. Chat, session and phone render different densities of this same presentation. */
import type { AgentAttention, AgentStartPhase, AgentStatusView, AgentWaitKind } from './agentStatus'

/** 可达:只有聊天侧有这一轴(会话页与手机会话行上的会话就在那台机器上)。 */
export type AgentReachability = 'online' | 'offline' | 'archived' | 'removed' | 'pending'

const AGENT_STATUS_TONES = [
  'running',
  'parked',
  'needs_user',
  'error',
  'done',
  'idle',
  'online',
  'offline',
  'archived',
  'removed',
  'pending',
  'starting',
  'resuming',
  'none',
] as const
export type AgentStatusTone = (typeof AGENT_STATUS_TONES)[number]

/**
 * 文案键:三套文案目录(会话页 `messages.ts`、咕咕 i18next `common`、手机同一个 i18next)里都叫 `agentStatus.<label>`,
 * 逐字一致由 parity 测试钉住。
 */
export const AGENT_STATUS_LABELS = [
  'running',
  'parked',
  'needsApproval',
  'needsAnswer',
  'needsPlanReview',
  'needsAction',
  'error',
  'done',
  'idle',
  'online',
  'offline',
  'archived',
  'removed',
  'pending',
  'starting',
  'resuming',
  'none',
] as const
export type AgentStatusLabel = (typeof AGENT_STATUS_LABELS)[number]

export interface AgentStatusPresentation {
  tone: AgentStatusTone
  label: AgentStatusLabel
  /** 画动效(转圈 / 脉冲):只有一轮在飞。park 是同一枚字形、静止。 */
  animate: boolean
  /** 未读加粗:这一轮做完了、看的人还没看。做完不另上色。 */
  emphasis: boolean
}

/**
 * 被动「需要你」计数(铃铛角标、项目点、手机项目页):等待人操作,或还没看过的失败。
 * 失败一旦看过(宿主的已读位),仍留在铃铛列表和侧栏分组里(它们按 `presentationAttention` 列),只是不再计数 ——
 * ❌ 一个月前的旧失败堆进计数。
 * 已读位缺失(旧宿主)按看过算。
 */
export function isNeedsYou(presentation: AgentStatusPresentation | null | undefined, unseen: boolean): boolean {
  return presentation?.tone === 'needs_user' || (presentation?.tone === 'error' && unseen)
}

/** 要人来处理:需要你或出错。行尾、头像角标这类提醒标记读它。 */
export function presentationAttention(presentation: AgentStatusPresentation | null | undefined): AgentAttention {
  return presentation?.tone === 'needs_user' || presentation?.tone === 'error' ? presentation.tone : null
}

type AgentStatusInput = {
  reading: AgentStatusView | null
  reachability?: AgentReachability
  unseen?: boolean
  /** A session-life session's lifecycle word, as `displayStatus` composed it (a start that continues the engine's own
   * session is said as resuming); it answers before the reading. */
  lifecycle?: AgentStartPhase | 'archived' | 'offline' | null
}

const WAIT_LABEL: Readonly<Record<AgentWaitKind, AgentStatusLabel>> = {
  approval: 'needsApproval',
  question: 'needsAnswer',
  plan: 'needsPlanReview',
  dialog: 'needsAction',
}

const still = (tone: AgentStatusTone, label: AgentStatusLabel = tone as AgentStatusLabel): AgentStatusPresentation => ({
  tone,
  label,
  animate: false,
  emphasis: false,
})

/** Reachability and lifecycle take priority. Without a reading, show online only when reachable. */
export function presentAgentStatus(input: AgentStatusInput & { hostOnline: boolean }): AgentStatusPresentation | null
export function presentAgentStatus(input: AgentStatusInput): AgentStatusPresentation
export function presentAgentStatus(input: AgentStatusInput & { hostOnline?: boolean }): AgentStatusPresentation | null {
  const { reading, reachability, unseen = false, hostOnline = true, lifecycle } = input
  if (reachability === 'removed' || reachability === 'archived' || reachability === 'offline' || reachability === 'pending') return still(reachability)
  if (lifecycle) return still(lifecycle === 'failed' ? 'error' : lifecycle)
  // A disconnected host cannot confirm work is still running. Keep the state unknown.
  if (!hostOnline && reading?.status === 'working') return null
  const online = reachability === 'online'
  return reading === null ? still(online ? 'online' : 'none') : presentReading(reading, online, unseen)
}

/** The reading's own cell, once reachability and lifecycle have had their say. */
function presentReading(reading: AgentStatusView, online: boolean, unseen: boolean): AgentStatusPresentation {
  switch (reading.status) {
    case 'working':
      return reading.detail === 'parked' ? still('parked') : { tone: 'running', label: 'running', animate: true, emphasis: false }
    case 'needs_user':
      return still('needs_user', reading.detail && Object.hasOwn(WAIT_LABEL, reading.detail) ? WAIT_LABEL[reading.detail as AgentWaitKind] : 'needsAction')
    case 'error':
      return still('error')
    case 'idle':
      return reading.detail === 'done' && unseen ? { tone: 'done', label: 'done', animate: false, emphasis: true } : still(online ? 'online' : 'idle')
  }
}
