import { eq } from 'drizzle-orm'
import { pluginRegistry } from '@gugu/session-plugins/agents'
import { sessionMcpDeliveryOn, type ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { LIBRARY_SKILL_EXTENSION_ID } from '@shared/skill-library'
import type { LibraryMcpServer } from '@shared/mcp-library'
import type { SessionLibraryMcpFact } from '@shared/core/sessions/session-config'
import { db } from '@main/db/client'
import { workspaces as workspacesTable } from '@main/db/schema'
import { mcpLibraryService, planLibraryMcpDelivery } from '@main/core/mcp-library/service'
import { skillLibraryService } from '@main/core/skill-library/service'
import { mcpService } from '@main/core/mcp/services/McpService'
import { getSessions } from './getSessions'
import { setSessionLibraryMcp } from './set-session-mcp-servers'

export type EmdashSessionProvisionInput = {
  sessionId: string
  providerId: string
  surface: 'acp' | 'tui'
  cwd: string
  projectId: string
  /**
   * spec session-graph:起这条会话的一方**显式**给的名字(`gugu_session spawn` 的 title)。
   *
   * ⚠️ 它必须**和 provider/surface/cwd 一样**跟着这份投影走,不是可选的锦上添花:开户不止 session start
   * 一条路 —— 派活那条消息进路由时,路由也会 provision(`sessionpage:ensure-agent-address`),而它跑得比
   * session start 快。少了这一格,那条路就用「<引擎 label> <序号>」把号先开了,后面的幂等复用再也改不回来。
   * ⚠️ 这一格是**按路径穷举**补上的,不是由一次读数指认的:真机上那次「config 里是「小弟」、联系人却叫
   * `Codex 2`」后来查明是判据被共享账号里上一条用例的残留满足(判据已收紧)。但这条路径确实会开户、
   * 确实跑在 session start 之前,少了它就是一个真实存在的抢跑口子 —— 按「同一事实要走遍每条开户路径」补齐。
   */
  displayName?: string
}

/** Resolve the generic session facts needed to provision its optional Gugu address before runtime start. */
export async function emdashSessionProvisionInput(target: {
  projectId: string
  sessionId: string
}, options: { includeArchived?: boolean } = {}): Promise<EmdashSessionProvisionInput | null> {
  const rows = await getSessions(options)
  const session = rows.find((row) => row.id === target.sessionId && row.projectId === target.projectId)
  if (!session) return null
  if (!session.workspaceId) throw new Error('Session workspace is not ready')
  const [workspace] = await db
    .select({ path: workspacesTable.path })
    .from(workspacesTable)
    .where(eq(workspacesTable.id, session.workspaceId))
    .limit(1)
  if (!workspace?.path) throw new Error('Session workspace path is not ready')
  return {
    sessionId: session.id,
    providerId: session.providerId,
    surface: session.runtime === 'acp' ? 'acp' : 'tui',
    cwd: workspace.path,
    projectId: session.projectId,
    displayName: session.agentDisplayName,
  }
}

export type EmdashLibraryMcpForSession = {
  /** 送进这条任务的那几台(包建好时还要再按咕咕自己的那几台去一次撞名,见 capability-bundle)。 */
  servers: LibraryMcpServer[]
  /** 该带、在这里却留在外面的那几台和原因。 */
  leftOut: SessionLibraryMcpFact['leftOut']
}

/**
 * 资源库 → MCP:这条任务新建时带上的那几台,按名字现取这台机器的列表(会话能力包的桥每次开 / 续开都问一次)。
 * 留在外面的,按顺序判:资源库里已经没有 / 这一家这条腿收不到(descriptor 的 `units.mcp` 不是 native)/
 * 这条腿只收 http / 这一家这条任务自己就有同名的(用户级、本地级、项目级都算,按任务目录读;以它自己的为准)。
 */
export async function emdashLibraryMcpForSession(sessionId: string): Promise<EmdashLibraryMcpForSession> {
  const session = (await getSessions()).find((row) => row.id === sessionId)
  const names = session?.libraryMcp ?? []
  if (!session || names.length === 0) return { servers: [], leftOut: [] }
  const { servers, missing } = await mcpLibraryService.selected(names)
  const delivery = sessionMcpDeliveryOn(
    pluginRegistry.get(session.providerId)?.capabilities.sessionBundle,
    session.runtime === 'acp' ? 'acp' : 'tui',
  )
  const provision = delivery.channel ? await emdashSessionProvisionInput({ projectId: session.projectId, sessionId }) : null
  const own = delivery.channel
    ? new Set((await mcpService.listForAgent(session.providerId, provision?.cwd)).map((server) => server.name))
    : new Set<string>()
  return planLibraryMcpDelivery({ servers, missing, delivery, own })
}

/**
 * #1800 资源库 → 技能:这条会话那一家会多拿到的用户技能 —— 开着的、它自己(用户级或这个项目里)还没有同名的。
 * 与 App 的技能同一条路进会话(`extensionSkills`),挂在哪由各家原样决定。
 */
export async function emdashLibrarySkillsForSession(sessionId: string): Promise<ExtensionSkill[]> {
  const session = (await getSessions()).find((row) => row.id === sessionId)
  if (!session) return []
  const provision = await emdashSessionProvisionInput({ projectId: session.projectId, sessionId })
  const { skills } = await skillLibraryService.forSession(session.providerId, provision?.cwd)
  return skills.map((skill) => ({ extensionId: LIBRARY_SKILL_EXTENSION_ID, name: skill.name, description: skill.description, dir: skill.dir }))
}

/** 包建好以后记下这一次的送达事实(`/mcp` 面板读它)。 */
export async function emdashRecordLibraryMcp(sessionId: string, fact: SessionLibraryMcpFact): Promise<void> {
  await setSessionLibraryMcp(sessionId, fact)
}
