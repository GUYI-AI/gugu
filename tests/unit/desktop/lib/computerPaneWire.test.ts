import { expect, it, vi } from 'vitest'
import { computerPaneReadChannel, computerPaneResultChannel } from '@shared/events/appEvents'

const f = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, data: unknown) => void>()
  return { handlers, windows: [] as unknown[] }
})
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => f.windows } }))
vi.mock('@main/lib/host-ipc', () => ({
  getHostIpc: () => ({
    ipcMain: {
      on: (name: string, listen: (event: unknown, data: unknown) => void) => f.handlers.set(name, listen),
      removeListener: (name: string) => f.handlers.delete(name),
    },
  }),
}))
import { readLocalComputerPanes } from '@main/core/browser/computer-pane-read'

function window(url: string) {
  const contents = { send: vi.fn(), getURL: () => url, isDestroyed: () => false, getType: () => 'window', mainFrame: {} }
  return { webContents: contents, isDestroyed: () => false }
}
it('only asks the local shell and ignores matching messages from remote senders or subframes', async () => {
  const shell = window(process.env.VITE_DEV_SERVER_URL || 'gugu-app://app/index.html')
  const guest = window('gugu-ext://synthetic/index.html')
  f.windows.splice(0, f.windows.length, shell, guest)
  const res = readLocalComputerPanes({ projectId: 'project', sessionId: 'session', chatIds: ['fixture-group'] }, new AbortController().signal)
  const [[name, input]] = shell.webContents.send.mock.calls
  expect(name).toBe(computerPaneReadChannel.name)
  expect(input).toMatchObject({ sessionId: 'session', chatIds: ['fixture-group'] })
  expect(guest.webContents.send).not.toHaveBeenCalled()
  const handler = f.handlers.get(computerPaneResultChannel.name)!
  const data = { requestId: input.requestId, tabs: [] }
  handler({ sender: guest.webContents, senderFrame: guest.webContents.mainFrame }, data)
  handler({ sender: shell.webContents, senderFrame: {} }, data)
  handler({ sender: { id: 4 }, senderFrame: null }, data)
  expect(f.handlers.has(computerPaneResultChannel.name)).toBe(true)
  handler({ sender: shell.webContents, senderFrame: shell.webContents.mainFrame }, data)
  await expect(res).resolves.toEqual([])
  expect(f.handlers.size).toBe(0)
})

it('does not start a native tab lookup without a local host window', async () => {
  f.windows.length = 0
  await expect(readLocalComputerPanes({ projectId: 'project', sessionId: 'session', chatIds: [] }, new AbortController().signal)).resolves.toEqual([])
  expect(f.handlers.size).toBe(0)
})

it('gives the tabs of the windows that answer when one is stuck, and fails only when none answers', async () => {
  vi.useFakeTimers()
  try {
    const url = process.env.VITE_DEV_SERVER_URL || 'gugu-app://app/index.html'
    const [stuck, shell] = [window(url), window(url)]
    f.windows.splice(0, f.windows.length, stuck, shell)
    const ask = () => readLocalComputerPanes({ projectId: 'project', sessionId: 'session', chatIds: [] }, new AbortController().signal)
    const some = ask()
    const tab = { scope: 'session', scopeId: 'session', tabId: 't', title: 'Tea', kind: 'browser' }
    f.handlers.get(computerPaneResultChannel.name)!({ sender: shell.webContents, senderFrame: shell.webContents.mainFrame },
      { requestId: shell.webContents.send.mock.calls[0]![1].requestId, tabs: [tab] })
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(some).resolves.toEqual([tab])
    const none = expect(ask()).rejects.toThrow('did not respond')
    await vi.advanceTimersByTimeAsync(5_000)
    await none
  } finally { vi.useRealTimers() }
})
