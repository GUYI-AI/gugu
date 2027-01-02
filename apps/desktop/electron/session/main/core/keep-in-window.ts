import { randomUUID } from 'crypto'
import type { WebContents } from 'electron'
import type { FileActor } from '@gugu/core/shared/fileResolver'
import { getMainWindow } from '@main/app/window'
import type { KeptFile, Keeping } from '../../../../shared/keeping'

/**
 * Asked of the window, which holds the team's restriction; a window that is gone lets nothing out. A yes carries who is
 * signed in there as this save starts (@@@kept-by), handed back with the record.
 */
function mayKeep(window: WebContents, files: readonly KeptFile[]): Promise<{ by?: FileActor } | null> {
  if (window.isDestroyed()) return Promise.resolve(null)
  const id = randomUUID()
  return new Promise(resolve => {
    const done = (allowed: { by?: FileActor } | null) => {
      window.off('ipc-message', heard); window.off('destroyed', gone); window.off('render-process-gone', gone); window.off('did-navigate', gone)
      resolve(allowed)
    }
    const heard = (_event: unknown, channel: string, answer?: { id?: string; ok?: boolean; by?: FileActor }) => {
      if (channel === 'files:may-keep:answer' && answer?.id === id) done(answer.ok === true ? { by: answer.by } : null)
    }
    const gone = () => done(null)
    window.on('ipc-message', heard); window.on('destroyed', gone); window.on('render-process-gone', gone); window.on('did-navigate', gone)
    window.send('files:may-keep', { id, files })
  })
}

/**
 * Main's one way out (@@@keeping), for its own menus and for an App: the main window is asked first and told after.
 * Always that window, whichever one the person pressed in: a pop-out is drawn by it and runs no script of its own.
 * `saved: false`: refused, or the person cancelled.
 */
export async function keepInWindow<R extends { saved: boolean }>(files: readonly KeptFile[], run: (leave: Keeping) => Promise<R>): Promise<R | { saved: false }> {
  const window = getMainWindow()?.webContents
  const allowed = window && await mayKeep(window, files)
  if (!window || !allowed) return { saved: false }
  const result = await run({} as Keeping)
  if (result.saved && files.length && !window.isDestroyed()) window.send('files:saved', { files, by: allowed.by })
  return result
}
