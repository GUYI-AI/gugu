// @vitest-environment jsdom
// Signing out an account ends its process, and only main can decide that: the preload offers main's decision
// (account-sign-out:commit) to the window.
import { afterEach, expect, it, vi } from 'vitest'

async function exposedApi() {
  vi.resetModules()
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

it('offers main\'s sign-out decision', async () => {
  const { api, invoke } = await exposedApi()
  await (api.commitAccountSignOut as (owner: string) => Promise<unknown>)('account-a')
  expect(invoke).toHaveBeenCalledWith('account-sign-out:commit', 'account-a')
})
