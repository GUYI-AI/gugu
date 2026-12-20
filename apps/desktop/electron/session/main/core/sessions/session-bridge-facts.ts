import type { DeviceSessionDigestEntry } from '@gugu/core/cloud/deviceRuntime'
import { parseAgentStatusView, type AgentStatusView } from '@gugu/core/shared/agentStatus'
import { agentIdsBySession } from '@main/core/sessionpage/sessionpage-session-agent'
import { listSessionStates } from '@main/core/session-timeline/service'
import { log } from '@main/lib/logger'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { listedSessionRows } from './session-row-readers'
import { mapSessionRowToSession } from './utils'
import { sessionPlatformModels } from './platform-model-selection'
import { sessionReportedModels } from './session-reported-model'
import { sessionModelFromDecision, type SessionModel } from './session-model-fact'

// Workspace sessions belong in the task list and carry no project name.
function projectNames(projects: ReadonlyArray<{ id: string; name: string; kind?: string | null }>) {
  return new Map(projects.filter(project => project.kind !== 'workspace').map(project => [project.id, project.name]))
}

// Sidebar facts include archived and PTY sessions; the local DB owns their displayed status and title.
export async function emdashSessionpageSessionFacts(): Promise<Array<{
  sessionId: string
  projectId: string
  title: string
  status: AgentStatusView | null
  isPinned: boolean
  createdAt?: string
  lastInteractedAt: string | null
  model: SessionModel
}>> {
  // Through the one listing source, archived rows included: a row this home cannot name is in no list (@@@session-outside-home).
  const rows = listedSessionRows(await db.select().from(sessions)).map(({ row, name }) => mapSessionRowToSession(row, false, name))
  const ids = rows.map(session => session.id)
  const [decisions, reported] = await Promise.all([sessionPlatformModels(ids), sessionReportedModels(ids)])
  return rows.map((session) => ({
    sessionId: session.id,
    projectId: session.projectId,
    title: session.title,
    // 行 → Conversation 的映射器总是写这两格(`mapSessionRowToSession`);类型上可选只因渲染侧的乐观对象。
    status: session.agentStatus
      ? { status: session.agentStatus, detail: session.agentStatusDetail ?? null }
      : null,
    isPinned: session.isPinned === true,
    createdAt: session.createdAt,
    lastInteractedAt: session.lastInteractedAt ?? null,
    model: sessionModelFromDecision(decisions.get(session.id), session.model ?? null, reported.get(session.id) ?? null),
  }))
}

type HostSessionDigestEntry = DeviceSessionDigestEntry & Required<Pick<DeviceSessionDigestEntry,
  'status' | 'isPinned' | 'isPinnedToSidebar' | 'unseen' | 'parentConversationId'
>>

// Heartbeat reads a DB-limited metadata view for offline devices; messages and timeline content stay local.
// #3340 Keep the limit in the database so heartbeat work stays bounded as sessions grow. Offline phones get state only, never message or timeline content.
export function sessionpageSessionDigest(limit: number): HostSessionDigestEntry[] {
  refreshDigestAgents()
  const agents = digestAgents
  const { projects, sessions } = listSessionStates(limit, { schedules: false })
  const names = projectNames(projects)
  return sessions.map(session => ({
    nativeInputVersion: session.nativeInputVersion,
    ...(session.nativeInputIdentity ? { nativeInputIdentity: true as const } : {}),
    ...(session.nativeInputSteering ? { nativeInputSteering: true as const } : {}),
    runtime: session.runtime,
    conversationId: session.conversationId,
    projectId: session.projectId,
    projectName: names.get(session.projectId) ?? '',
    title: session.title,
    harness: session.harness,
    agentStatus: session.agentStatus,
    status: parseAgentStatusView(session.status ?? null),
    lastInteractedAt: session.lastInteractedAt,
    supported: session.supported,
    // Modern hosts provide these fields; only older snapshots omit them.
    // Offline phones render from this digest alone. Missing fields can turn pinned into unpinned, unread into read, and a child into a peer; omission is reserved for legacy hosts.
    isPinned: session.isPinned === true,
    isPinnedToSidebar: session.isPinnedToSidebar === true,
    unseen: session.unseen === true,
    parentConversationId: session.parentConversationId ?? null,
    ...(session.bornInChatId !== undefined ? { bornInChatId: session.bornInChatId } : {}),
    // Use the previous roster load; omit agent IDs until the first one completes.
    ...(agents ? { agentUserId: agents.get(session.conversationId)?.slice('user:'.length) ?? null } : {}),
  }))
}

/** 摘要里的「这条会话的 agent」:花名册的上一份读数(sessionpageSessionDigest 每次被叫时顺手刷新下一份)。 */
let digestAgents: Map<string, string> | null = null
let digestAgentsInflight = false
function refreshDigestAgents(): void {
  if (digestAgentsInflight) return
  digestAgentsInflight = true
  agentIdsBySession(process.env)
    .then((ids) => {
      digestAgents = ids
    })
    .catch((error: unknown) => {
      log.warn('session digest: read agent roster failed', { error: String(error) })
    })
    .finally(() => {
      digestAgentsInflight = false
    })
}
