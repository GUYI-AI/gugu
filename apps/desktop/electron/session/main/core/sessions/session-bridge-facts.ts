import { parseAgentStatusView, type AgentStatusView } from '@gugu/core/shared/agentStatus'
import { getProjects } from '@main/core/projects/operations/getProjects'
import { agentIdsBySession } from '@main/core/sessionpage/sessionpage-session-agent'
import { listSessionStates } from '@main/core/session-timeline/service'
import { log } from '@main/lib/logger'
import { getSessions } from '@main/core/sessions/getSessions'
import { sessionPlatformModels } from './platform-model-selection'
import { sessionReportedModels } from './session-reported-model'
import { sessionModelFromDecision, type SessionModel } from './session-model-fact'

/**
 * The task sidebar's facts for each existing session, including archived tasks: its title, project, status,
 * its recorded model, whether it is pinned, and when it was last active. `session_peers` rows join these facts to identity.
 * This is deliberately a separate bridge from ACP runtime summaries: PTY sessions have no ACP summary, and a
 * runtime summary is not the source of the user's sidebar label. Status is the session-page status writer's
 * reading in this machine's task DB — the same column the sidebar and the phone digest read.
 */
export async function emdashSessionpageSessionFacts(): Promise<Array<{
  sessionId: string
  projectId: string
  title: string
  projectName: string
  status: AgentStatusView | null
  isPinned: boolean
  lastInteractedAt: string | null
  model: SessionModel
}>> {
  const [rows, projectRows] = await Promise.all([getSessions({ includeArchived: true }), getProjects()])
  const ids = rows.map(session => session.id)
  const [decisions, reported] = await Promise.all([sessionPlatformModels(ids), sessionReportedModels(ids)])
  // #609 workspace 不是项目,不带名字(与心跳摘要同一条,见 sessionpageSessionDigest)。
  const projectName = new Map(projectRows.filter((project) => project.kind !== 'workspace').map((project) => [project.id, project.name]))
  return rows.map((session) => ({
    sessionId: session.id,
    projectId: session.projectId,
    title: session.title,
    projectName: projectName.get(session.projectId) ?? '',
    // 行 → Conversation 的映射器总是写这两格(`mapSessionRowToSession`);类型上可选只因渲染侧的乐观对象。
    status: session.agentStatus
      ? { status: session.agentStatus, detail: session.agentStatusDetail ?? null }
      : null,
    isPinned: session.isPinned === true,
    lastInteractedAt: session.lastInteractedAt ?? null,
    model: sessionModelFromDecision(decisions.get(session.id), session.model ?? null, reported.get(session.id) ?? null),
  }))
}

/**
 * 这台机器上会话的**状态摘要**,随设备心跳写进云端 —— 机器离线后手机就只剩它可读了
 * (product spec 的验收:离线时仍要看得到会话状态)。
 *
 * 只出**状态**,不出正文:会话名、harness、状态、最后动静、项目名。时间线内容与消息正文
 * 一概不进 —— 「内容不在手机落库」那条边界没有放开,放开的只是「离线时也知道它卡在哪儿」。
 *
 * 同步函数:心跳那头要的就是「此刻这台机器上是什么样」,而 listSessionStates 读的是本地库,本来就是同步的。
 * 条数由心跳侧给(DEVICE_SESSION_DIGEST_LIMIT),在库里就截(#3340:每一拍不随会话数长);最近动过的排在前面。
 */
export function sessionpageSessionDigest(limit: number): Array<{
  nativeInputVersion?: 1 | 2
  /** Client identity survives host queue admission and provider transcript IDs. */
  nativeInputIdentity?: true
  nativeInputSteering?: true
  runtime?: 'acp' | 'pty' | 'unknown'
  conversationId: string
  projectId: string
  projectName: string
  title: string
  harness: string
  agentStatus: string | null
  status: AgentStatusView | null
  lastInteractedAt: string | null
  supported: boolean
  isPinned: boolean
  isPinnedToSidebar: boolean
  unseen: boolean
  parentConversationId: string | null
  agentUserId?: string | null
}> {
  refreshDigestAgents()
  const agents = digestAgents
  const { projects, sessions } = listSessionStates(limit, { schedules: false })
  // #609 workspace(任务工作区、替人登记的 ~)不是项目:摘要里不带它的名字,读方据此把它的会话列进「任务」。
  const projectName = new Map(projects.filter((project) => project.kind !== 'workspace').map((project) => [project.id, project.name]))
  return sessions
    .map((session) => ({
      nativeInputVersion: session.nativeInputVersion,
      ...(session.nativeInputIdentity ? { nativeInputIdentity: true as const } : {}),
      ...(session.nativeInputSteering ? { nativeInputSteering: true as const } : {}),
      runtime: session.runtime,
      conversationId: session.conversationId,
      projectId: session.projectId,
      projectName: projectName.get(session.projectId) ?? '',
      title: session.title,
      harness: session.harness,
      agentStatus: session.agentStatus,
      status: parseAgentStatusView(session.status ?? null),
      lastInteractedAt: session.lastInteractedAt,
      supported: session.supported,
      // 离线时手机看的就是这份。少了这三项,离线的会话列表会把置顶画成没置顶、
      // 未读画成已读、子 agent 画成平级 —— 那不是「信息少一点」,是画错。
      // 这里三项都读得到(本地库就在手边),所以给确定值;❌ 不写 `?? false` 之类的兜底,
      // 缺席的语义在读侧(normalizeSessionDigest)是「老宿主不报」,与这里给不出值不是一回事。
      isPinned: session.isPinned === true,
      isPinnedToSidebar: session.isPinnedToSidebar === true,
      unseen: session.unseen === true,
      parentConversationId: session.parentConversationId ?? null,
      // #7199 花名册是异步读的、这里是同步的:用上一轮读到的(心跳每轮都来,晚一拍);一次都没读到就不带这一格。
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
