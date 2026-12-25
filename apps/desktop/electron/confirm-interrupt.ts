import { dialog, type BrowserWindow } from 'electron'
import type { interruptCopy } from '../shared/host-localization'

/** Asks the person whether a restart may interrupt the tasks that are running; staying is the default. */
export async function confirmInterrupt(window: BrowserWindow | null, copy: ReturnType<typeof interruptCopy>): Promise<boolean> {
  const options = {
    type: 'question' as const,
    message: copy.title,
    detail: copy.detail,
    buttons: [copy.restart, copy.later],
    defaultId: 1,
    cancelId: 1,
  }
  const { response } = await (window && !window.isDestroyed()
    ? dialog.showMessageBox(window, options)
    : dialog.showMessageBox(options))
  return response === 0
}
