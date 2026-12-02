import { app } from 'electron'
import { indexSessionsInBackground, type SessionIndexLogger } from '@main/core/session-index/background'
import type { HostIpc } from '@main/lib/host-ipc'
import { log } from '@main/lib/logger'

/** Host service readiness, rather than module initialization, starts the optional index work. */
export function startSessionpageSearchBackfill(logger: SessionIndexLogger): void {
  void indexSessionsInBackground(logger).catch((error: unknown) => logger.error({ error: String(error) }, 'Session index failed'))
}

export async function maybeStartDevWsHost(): Promise<HostIpc | null> {
  if (app.isPackaged || process.env.GUGU_TASK_HOST_WS !== '1') return null
  const { startSessionHostWsServer } = await import('./host-ws/server')
  const server = await startSessionHostWsServer({
    host: process.env.GUGU_TASK_HOST_BIND,
    port: process.env.GUGU_TASK_HOST_PORT ? Number(process.env.GUGU_TASK_HOST_PORT) : undefined,
    token: process.env.GUGU_TASK_HOST_TOKEN,
  })
  log.warn('[task-web-host] dev-only WebSocket host is OPEN (GUGU_TASK_HOST_WS=1)', {
    url: server.url,
  })
  return server.hostIpc
}
