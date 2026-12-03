import { eq } from 'drizzle-orm'
import { pluginRegistry } from '@gugu/session-plugins/agents'
import { sessionMcpDeliveryOn, type ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { LIBRARY_SKILL_APP_ID } from '@shared/skill-library'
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
  // 路由派活可早于运行时启动开户，两条入口须同传显式的会话标题。
  displayName?: string
}

/** Resolve the generic session facts needed to provision its optional Gugu address before runtime start. */
export async function emdashSessionProvisionInput(target: {
  projectId: string
  sessionId: string
}, options: { includeArchived?: boolean } = {}): Promise<EmdashSessionProvisionInput | null> {
  const session = (await getSessions(options)).find(row => row.id === target.sessionId && row.projectId === target.projectId)
  if (!session) return null
  if (!session.workspaceId) throw new Error('Session workspace is not ready')
  const path = (await db.select({ path: workspacesTable.path }).from(workspacesTable)
    .where(eq(workspacesTable.id, session.workspaceId)).limit(1)).at(0)?.path
  if (!path) throw new Error('Session workspace path is not ready')
  return {
    sessionId: session.id,
    providerId: session.providerId,
    surface: session.runtime === 'acp' ? 'acp' : 'tui',
    cwd: path,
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

// 每次开启或重开按宿主能力与任务已有 MCP 决定资源库里哪些可以送达。
// Filter missing entries, unsupported native/HTTP transports, then same-name MCPs read from this task's directory.
// The task's user, local or project MCP wins on a same-name match.
export async function emdashLibraryMcpForSession(sessionId: string): Promise<EmdashLibraryMcpForSession> {
  const session = (await getSessions()).find((row) => row.id === sessionId)
  if (!session?.libraryMcp?.length) return { servers: [], leftOut: [] }
  const { servers, missing } = await mcpLibraryService.selected(session.libraryMcp)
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
 * 与 App 的技能同一条路进会话(`appSkills`),挂在哪由各家原样决定。
 */
export async function emdashLibrarySkillsForSession(sessionId: string): Promise<ExtensionSkill[]> {
  const session = (await getSessions()).find((row) => row.id === sessionId)
  if (!session) return []
  const provision = await emdashSessionProvisionInput({ projectId: session.projectId, sessionId })
  const { skills } = await skillLibraryService.forSession(session.providerId, provision?.cwd)
  return skills.map((skill) => ({ extensionId: LIBRARY_SKILL_APP_ID, name: skill.name, description: skill.description, dir: skill.dir }))
}

/** 包建好以后记下这一次的送达事实(`/mcp` 面板读它)。 */
export async function emdashRecordLibraryMcp(sessionId: string, fact: SessionLibraryMcpFact): Promise<void> {
  await setSessionLibraryMcp(sessionId, fact)
}
