import { beforeEach } from 'vitest'

// A signed-in window has its socket, so one request that gets no answer does not put the link down (@@@link). A suite that
// is about the link starts without one (freshLink.ts).
beforeEach(async () => {
  if (typeof window === 'undefined') return
  const connection = await import('../../apps/desktop/src/lib/connection/link')
  if ('link' in connection) (connection.link as Partial<typeof connection.link> | undefined)?.socketOpened?.()
})
