import { busyForVersionSwitch, parseAgentStatusView } from '@gugu/core/shared/agentStatus'
import { hydrateLife, shouldStartOnHydrate } from '@gugu/core/local/session-life/step'
import { db } from '@main/db/client'
import { projects as projectsTable, sessions } from '@main/db/schema'
import { and, inArray, isNull } from 'drizzle-orm'
import { hasAgentInstallsInProgress } from '@main/core/agents/install-progress-ledger'
import { sessionBootTasks } from '@main/core/boot-tasks'
import { integrationConnectionService } from '@main/core/integrations/integration-connection-service'
import { activeSessionStates } from '@main/core/session-timeline/service'
import { lifePending, lifeStore } from './session-pending'
import { sessionProcess } from './session-process'

/** Same heartbeat, same ledger; discard tasks archived/deleted through any entry point. */
export function sessionpageBootFailures() {
  const failures = sessionBootTasks.snapshot()
  const ids = failures.map(failure => failure.taskId).filter(Boolean)
  if (ids.length) {
    try {
      const live = new Set([
        ...db.select({ id: sessions.id }).from(sessions)
          .where(and(inArray(sessions.id, ids), isNull(sessions.archivedAt))).all().map(row => row.id),
        ...db.select({ id: projectsTable.id }).from(projectsTable).where(inArray(projectsTable.id, ids)).all().map(row => row.id),
      ])
      for (const id of ids) if (!live.has(id)) sessionBootTasks.clearTask(id)
    } catch { /* A failed optional read retains bounded diagnostics, never blocks the heartbeat. */ }
  }
  return sessionBootTasks.snapshot()
}

/**
 * #6264 server 换版时这台机器(这个账号)算不算忙 —— 写进 activity.json 的 busy,守护进程据此决定现在换还是等空闲。
 * 只数账号进程一重启就会被打断的会话(`busyForVersionSwitch`,「会不会被打断」读 `sessionProcess(id).home`);
 * tmux 里的终端会话换版后照名字接回,不拦换版。未结束的集成授权和可自动恢复的待投递工作同样计入。
 * 只读可能忙的那几行(在干活的、Life 里压着待投递的),每一拍不随闲着的会话数长(#3340)。本机读数,❌ 进云端摘要。
 */
export function sessionpageVersionSwitchActivity(): { busy: boolean; busyAgents: number } {
  const busy = interruptibleSessions()
  return { busy: hasAgentInstallsInProgress() || integrationConnectionService.hasPendingAuthorizations() || busy.size > 0, busyAgents: busy.size }
}

/** The sessions this process's end would interrupt. */
export function interruptibleSessions(): Set<string> {
  const busy = new Set(activeSessionStates()
    .filter(session => busyForVersionSwitch(parseAgentStatusView(session.status ?? null), session.runtime, sessionProcess(session.conversationId)?.home ?? null))
    .map(session => session.conversationId))
  for (const [sessionId, pending] of lifePending()) {
    const stored = lifeStore.read(sessionId)
    // Which rows are the person's own bears only on their stop (it holds those): read them for a stopped session alone.
    const view = stored.hold?.reason === 'user-stop' ? lifeStore.pending(sessionId) : { ...pending, ownIds: {} }
    if (pending.dispatching.length > 0 || shouldStartOnHydrate(hydrateLife(stored), view)) busy.add(sessionId)
  }
  return busy
}
