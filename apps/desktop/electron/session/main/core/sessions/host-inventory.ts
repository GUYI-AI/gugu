import { getProjects } from '@main/core/projects/operations/getProjects'
import { projectEvents } from '@main/core/projects/project-events'
import { log } from '@main/lib/logger'
import { sessionArchivalInventory, type sessionArchivalState } from './session-archival'
import { sessionEvents } from './session-events'
import { sessionWorkspaceManager } from './session-workspace-manager'

// The host reaps absent sessions and projects; archived sessions and hidden projects still exist.
// @@@sessionpage This inventory is the session host's authority for its social-side projection. Archived sessions and hidden projects still count as present.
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
  // Some singleton bindings initialize late in the packaged build. Report a failed subscription and keep the others.
  // The packaged esbuild lazy ESM sections can leave sessionService undefined when the dev Vite build works. One failed listener must report its missing sync without aborting the backend; a dynamic import would cut off this CJS bundle.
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
  sub('session:archived', () => sessionEvents.on('session:archived', id => cb('session:archived', id)))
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
