import { randomUUID } from 'crypto'
import type { WebContents } from 'electron'
import type { ChatFile, Keeping } from '../../../../shared/keeping'

/** Asked of the window, which holds the team's restriction; a window that is gone lets nothing out. */
function mayKeep(window: WebContents, files: readonly ChatFile[]): Promise<boolean> {
  if (window.isDestroyed()) return Promise.resolve(false)
  const id = randomUUID()
  return new Promise(resolve => {
    const done = (ok: boolean) => {
      window.off('ipc-message', heard); window.off('destroyed', gone); window.off('render-process-gone', gone)
      resolve(ok)
    }
    const heard = (_event: unknown, channel: string, answer?: { id?: string; ok?: boolean }) => {
      if (channel === 'files:may-keep:answer' && answer?.id === id) done(answer.ok === true)
    }
    const gone = () => done(false)
    window.on('ipc-message', heard); window.on('destroyed', gone); window.on('render-process-gone', gone)
    window.send('files:may-keep', { id, files })
  })
}

/**
 * Main's one way out (@@@keeping), for its own menus and for an App: the window of `keepFile` is asked first and told
 * after. `saved: false`: refused, or the person cancelled.
 */
export async function keepInWindow<R extends { saved: boolean }>(window: WebContents | null | undefined, files: readonly ChatFile[], run: (leave: Keeping) => Promise<R>): Promise<R | { saved: false }> {
  if (!window || !await mayKeep(window, files)) return { saved: false }
  const result = await run({} as Keeping)
  if (result.saved && files.length && !window.isDestroyed()) window.send('files:saved', { files })
  return result
}
