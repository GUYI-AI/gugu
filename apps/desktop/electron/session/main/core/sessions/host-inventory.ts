import { getProjects } from '@main/core/projects/operations/getProjects'
import { projectEvents } from '@main/core/projects/project-events'
import { log } from '@main/lib/logger'
import { sessionArchivalInventory, type sessionArchivalState } from './session-archival'
import { sessionEvents } from './session-events'
import { sessionWorkspaceManager } from './session-workspace-manager'

/**
 * @@@sessionpage TASKPAGE-FUSION — the authoritative inventory the gugu host reconciles its social-side
 * projection against (session-page spec ⑨: the session page is the single source of truth; gugu's contacts and
 * groups are a projection of it). `sessionIds` = conversations that still EXIST, including archived;
 * `projectIds` = projects that still exist. The host reaps any session-page agent whose conversation is absent
 * here. Missing project inventory never archives its cloud group. Visibility and existence are separate:
 * an archived conversation keeps its identity, name, relationships and group seat.
 */
export async function emdashSessionpageInventory(): Promise<{
  sessionIds: string[]
  projectIds: string[]
  archival: NonNullable<ReturnType<typeof sessionArchivalState>>[]
}> {
  const archival = sessionArchivalInventory()
  // Detaching folders only hides a project. Its historical group must survive reaping.
  const projectRows = await getProjects({ includeHidden: true })
  return {
    sessionIds: archival.map((state) => state.sessionId),
    projectIds: projectRows.map((p) => p.id),
    archival,
  }
}

/** Reconcile retained task/roster projections when archival, project visibility or runtime mounts change. */
export function onEmdashSessionpageReapTrigger(
  cb: (reason: string, changedSessionId?: string) => void
): () => void {
  // ⚠️ 宿主把会话页后端的 main 打成一个 esbuild 包,其中一部分模块被包成 **lazy ESM 段**(`__esm(...)`):
  // 没被显式触碰过的段不会求值,于是这里的静态 binding 可能读到 undefined —— 实测 `sessionService` 就是
  // (e2e 里表现为 boot OK 之后立刻 unhandledRejection: "Cannot read properties of undefined (reading
  // 'on')",dev 的 vite 产物不分段所以一直没暴露)。根治要动打包配方(让这些段非 lazy 或显式 init);
  // 在那之前,**绝不能让一个订阅失败把会话页后端整体带崩** —— 每条订阅各自兜住,失败就响亮说清少了
  // 哪一条删除同步。动态 import 不是解:它会让这份 CJS 产物被截断。
  const offs: Array<() => void> = []
  const sub = (label: string, attach: () => () => void): void => {
    try {
      offs.push(attach())
    } catch (error) {
      log.error(
        `[sessionpage] SESSIONPAGE-FUSION: 订阅 ${label} 失败(打包产物里该单例未初始化)—— 这条删除同步会缺失`,
        error
      )
    }
  }
  // Archival fires after persistence, including tasks that never had a runtime mount.
  sub('session:archived', () =>
    sessionEvents.on('session:archived', id =>
      cb('session:archived', id))
  )
  sub('session:created', () => sessionEvents.on('session:created', (session, restored) => cb('session:created', restored ? session.id : undefined)))
  sub('project:deleted', () => projectEvents.on('project:deleted', () => cb('project:deleted')))
  // App shutdown tears down runtimes while task rows remain; the inventory still decides eligibility.
  sub('session:torn-down', () =>
    sessionWorkspaceManager.hooks.on('session:torn-down', () => cb('session:torn-down'))
  )
  return () => {
    for (const off of offs) off()
  }
}
