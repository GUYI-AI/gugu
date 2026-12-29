// A model's key in plain text and the transcript a feedback report carries are answered by the process that holds the
// account's sessions, to this computer's own window only (account-session-ipc.ts @@@own-window-channels).
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/platform-models', () => ({ loadCustomModels: async () => ({ readCustomModelKey: async (id: string) => `key of ${id}` }) }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/feedback-bundle', () => ({
  journalTurns: async () => [{ id: 't1', startedAt: 1 }, { id: 't2', startedAt: 2 }], sessionRecordFile: async () => null, currentSessionLogFile: () => null,
}))

const page = { mainFrame: {} }
const own = { sender: page, senderFrame: page.mainFrame }
const appPage = { sender: { mainFrame: {} }, senderFrame: {} }

async function register(serverMode: boolean) {
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  const { OWN_WINDOW_CHANNELS } = await import('../../../../apps/desktop/src/session/shared/lib/ipc/machine-shell-channels')
  const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>()
  registerAccountSessionIpcHandlers({
    state: { mainWindow: serverMode ? null : { isDestroyed: () => false, webContents: page } as never, mainRendererDocument: 1, deviceRuntimeHost: null },
    serverMode, handleShellChannel: (channel: string, handler: never) => { handlers.set(channel, handler) },
  } as never)
  expect([...handlers.keys()].sort()).toEqual([...OWN_WINDOW_CHANNELS].sort())
  return async (event: unknown, channel: string, ...args: unknown[]) => handlers.get(channel)!(event as never, ...args)
}

it('in the window: its own page is answered, an App page is not', async () => {
  const ask = await register(false)
  await expect(ask(own, 'custom-models:key', 'm1')).resolves.toBe('key of m1')
  await expect(ask(own, 'feedback:session', { sessionId: 's', turn: { id: 't1' } })).resolves.toMatchObject({ pid: process.pid, journal: { matchedBy: 'id', turns: [JSON.stringify({ id: 't1', startedAt: 1 })] } })
  await expect(ask(appPage, 'custom-models:key', 'm1')).rejects.toThrow('own window')
  await expect(ask(appPage, 'feedback:session', { sessionId: 's' })).rejects.toThrow('own window')
})

it('in an account\'s own process, which has no window: what the local link let through is answered', async () => {
  const ask = await register(true)
  await expect(ask({}, 'custom-models:key', 'm1')).resolves.toBe('key of m1')
  await expect(ask({}, 'feedback:session', {})).resolves.toMatchObject({ journal: null, record: null })
})
