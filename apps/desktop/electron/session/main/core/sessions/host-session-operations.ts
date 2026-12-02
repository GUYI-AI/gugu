import { archiveSession } from '@main/core/sessions/archiveSession'
import { getSessions } from '@main/core/sessions/getSessions'
import { runSessionAction } from '@main/core/sessions/session-orchestration'
import { stopExactSessionpageSession } from '@main/core/sessions/session-transport-stop'
import { sessionViewOfRuntime, type SessionView } from '@shared/core/sessions/sessions'

export async function disposeSessionpageAgentSession(input: {
  projectId: string
  sessionId: string
}): Promise<void> {
  await stopExactSessionpageSession(input).catch(() => false)
  await archiveSession(input.projectId, input.sessionId, { skipTransportStop: true, removeSocialIdentity: false })
    .catch(() => undefined)
}

/**
 * Exact session-page conversation lookup for the gugu DM projection/open action: does the mapped conversation still
 * exist. Its status, review gate and blocker are NOT read here — they ride the host's per-agent feed
 * (spec agent-status-writer), one channel for one fact.
 */
export async function emdashSessionExists(target: {
  projectId: string
  sessionId: string
}): Promise<boolean> {
  const rows = await getSessions()
  return rows.some((row) => row.id === target.sessionId && row.projectId === target.projectId)
}

/**
 * 这条映射会话现在以哪种展示开(编程 / 通用);null = 会话已不在。私聊头部的模式按钮(#7167)据此把「使用中」
 * 那种排在前面、写出来 —— 在聊天页上看不见任务页,不说的话两行长得一模一样,而点哪一行的代价差一次重启。
 */
export async function emdashSessionView(target: {
  projectId: string
  sessionId: string
}): Promise<SessionView | null> {
  const row = (await getSessions()).find((candidate) => candidate.id === target.sessionId && candidate.projectId === target.projectId)
  return row ? sessionViewOfRuntime(row.runtime ?? 'pty') : null
}

/** Stop the exact session-page conversation through its owning ACP or PTY runtime. */
export async function emdashStopSession(target: {
  projectId: string
  sessionId: string
}): Promise<void> {
  const stopped = await stopExactSessionpageSession(target)
  if (!stopped) throw new Error('mapped session-page session no longer exists')
}

/** Open a mapped DM file through the same validated task action used by task-session tools. */
export async function emdashOpenSessionFile(
  target: { projectId: string; sessionId: string },
  path: string,
): Promise<unknown> {
  const session = (await getSessions()).find((candidate) => candidate.id === target.sessionId)
  if (!session?.workspaceId || session.archivedAt) throw new Error('映射的会话工作区尚未就绪')

  return runSessionAction(
    { ...target, workspaceId: session.workspaceId },
    { action: 'open_in_tab', path, intent: 'preview' },
  )
}
