import { log } from '@main/lib/logger'
import { retryDetachedArchives } from './archiveSession'
import { sessionArchivalInventory } from './session-archival'
import { sessionEvents } from './session-events'

// @@@sessionpage Every task's archival state; the host projects it onto the roster and synchronizes it to the cloud.
export async function emdashSessionpageInventory(): Promise<{
  archival: ReturnType<typeof sessionArchivalInventory>
}> {
  await retryDetachedArchives()
  return { archival: sessionArchivalInventory() }
}

/** Synchronize the retained task/roster projection when a task is archived or restored. */
export function onEmdashSessionpageArchivalTrigger(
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
        `[sessionpage] SESSIONPAGE-FUSION: 订阅 ${label} 失败(打包产物里该单例未初始化)—— 这条归档同步会缺失`,
        error
      )
    }
  }
  // Archival fires after persistence, including tasks that never had a runtime mount.
  sub('session:archived', () => sessionEvents.on('session:archived', id => cb('session:archived', id)))
  sub('session:created', () => sessionEvents.on('session:created', (session, restored) => cb('session:created', restored ? session.id : undefined)))
  return () => {
    for (const off of offs) off()
  }
}
