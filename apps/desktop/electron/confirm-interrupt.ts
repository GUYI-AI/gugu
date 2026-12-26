import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron'
import { hostText, type HostCatalog, type interruptCopy } from '../shared/host-localization'

const show = (window: BrowserWindow | null, options: MessageBoxOptions) =>
  window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)

/** Asks the person whether the tasks that are running may be interrupted; staying is the default. */
export async function confirmInterrupt(window: BrowserWindow | null, copy: ReturnType<typeof interruptCopy>): Promise<boolean> {
  const { response } = await show(window, {
    type: 'question', message: copy.title, detail: copy.detail, buttons: [copy.restart, copy.later], defaultId: 1, cancelId: 1,
  })
  return response === 0
}

/** The account is not left: this session's Claude goes on in its terminal, or (no name) stopping the terminals failed. */
export function showTerminalStillRunning(window: BrowserWindow | null, copy: HostCatalog, name: string | null): void {
  const { title, detail, failed } = copy.terminalStillRunning
  void show(window, { type: 'warning', message: title, detail: name === null ? failed : hostText(detail, { name }) }).catch(() => undefined)
}
