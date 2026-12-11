import { randomUUID } from 'node:crypto'
import { BrowserWindow, type WebContents } from 'electron'
import { getHostIpc, type HostIpcInvokeEvent } from '@main/lib/host-ipc'
import { computerPaneReadChannel, computerPaneResultChannel, type ComputerPaneRequest, type ComputerPaneTab } from '@shared/events/appEvents'

function origin(url: string): string {
  const { protocol, host } = new URL(url)
  return protocol + '//' + host
}

// Guest and network transports never see the inventory request or supply its answer.
function appShell(contents: WebContents): boolean {
  if (contents.isDestroyed() || contents.getType() !== 'window') return false
  try { return origin(contents.getURL()) === origin(process.env.VITE_DEV_SERVER_URL || 'gugu-app://app/index.html') }
  catch { return false }
}

/** The tabs of one session and of these chats in this computer's windows; with `close`, `wake` or `rest`, after closing that one of them, bringing its page back, or no longer drawing it for an agent. */
export function readLocalComputerPanes(request: ComputerPaneRequest, signal: AbortSignal): Promise<ComputerPaneTab[]> {
  signal.throwIfAborted()
  const windows = BrowserWindow.getAllWindows()
    .filter(window => !window.isDestroyed() && appShell(window.webContents))
    .map(window => window.webContents)
  if (!windows.length) return Promise.resolve([])
  const requestId = randomUUID()
  const expected = new Set(windows)
  const channel = computerPaneResultChannel.name
  const { ipcMain } = getHostIpc()
  return new Promise((resolve, reject) => {
    const replies: ComputerPaneTab[] = []
    const finish = () => {
      ipcMain.removeListener(channel, receive)
      signal.removeEventListener('abort', abort)
      clearTimeout(timeout)
    }
    const abort = () => { finish(); reject(signal.reason) }
    const timeout = setTimeout(() => {
      finish()
      // One stuck window hides its own tabs, not everyone's.
      if (expected.size < windows.length) resolve(replies)
      else reject(new Error('The local tab directory did not respond'))
    }, 5_000)
    timeout.unref()
    function receive(event: HostIpcInvokeEvent, value: unknown) {
      const sender = event.sender as WebContents
      if (!expected.has(sender) || !appShell(sender) || event.senderFrame !== sender.mainFrame) return
      const answer = value as { requestId?: unknown; tabs?: ComputerPaneTab[] } | null
      if (answer?.requestId !== requestId || !Array.isArray(answer.tabs)) return
      expected.delete(sender)
      replies.push(...answer.tabs)
      if (!expected.size) { finish(); resolve(replies) }
    }
    ipcMain.on(channel, receive)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    for (const window of windows) {
      try { window.send(computerPaneReadChannel.name, { requestId, ...request }) }
      catch (error) { finish(); reject(error); break }
    }
  })
}
