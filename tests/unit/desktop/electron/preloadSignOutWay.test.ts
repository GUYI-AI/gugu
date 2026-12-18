// @vitest-environment jsdom
// Review (round 7): the window picks its sign-out way before it touches anything, from the same launch setting main
// follows: only with accounts in their own processes does the preload offer main's decision (account-sign-out:commit).
import { afterEach, expect, it, vi } from 'vitest'

async function exposedApi(mode: string | undefined) {
  vi.resetModules()
  if (mode === undefined) vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '')
  else vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', mode)
  vi.stubEnv('GUGU_SERVER_MODE', '')
  const worlds = new Map<string, Record<string, unknown>>()
  const invoke = vi.fn(async () => ({ cleanupFailed: null }))
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld: (name: string, api: Record<string, unknown>) => worlds.set(name, api) },
    ipcRenderer: {
      invoke, send: () => {}, on: () => {}, removeListener: () => {}, off: () => {},
      sendSync: (channel: string) => channel.includes('first-frame') ? { settled: [] } : [],
    },
    webUtils: { getPathForFile: () => '' },
  }))
  await import('../../../../apps/desktop/electron/preload')
  return { api: worlds.get('electronAPI')!, invoke }
}
afterEach(() => { vi.unstubAllEnvs(); vi.doUnmock('electron') })

it('offers main\'s sign-out decision only with accounts in their own processes', async () => {
  const on = await exposedApi('1')
  expect(on.api.commitAccountSignOut).toBeTypeOf('function')
  await (on.api.commitAccountSignOut as (owner: string) => Promise<unknown>)('account-a')
  expect(on.invoke).toHaveBeenCalledWith('account-sign-out:commit', 'account-a')
  expect((await exposedApi(undefined)).api.commitAccountSignOut).toBeUndefined()
})
