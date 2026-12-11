// @vitest-environment node
// @@@host-answers — an HTTP answer a main-process cloud client gets (any status) is sent to the renderer, every time; a
// request that fails in the network sends nothing. The renderer's connection owner keeps the one fact and dedupes
// (tests/unit/desktop/lib/reconnectClock.test.ts carries it from the platform's subscription to `back`).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ next: 'answer' as 'answer' | 'error' | 'down', sent: [] as string[] }))
vi.mock('@gugu/core/shared/egress', async (original) => {
  const actual = await original<typeof import('@gugu/core/shared/egress')>()
  return {
    ...actual,
    egress: {
      ...actual.egress,
      fetch: async () => {
        if (net.next === 'down') throw new TypeError('fetch failed')
        return new Response('[]', { status: net.next === 'error' ? 500 : 200, headers: { 'content-type': 'application/json' } })
      },
    },
  }
})
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined }, BrowserWindow: class {} }))
vi.mock('../../../../apps/desktop/electron/foundation/main-window', () => ({
  registeredMainWindow: { isDestroyed: () => false, webContents: { send: (channel: string) => { net.sent.push(channel) } } },
  setRegisteredMainWindow: () => undefined,
}))

const { makeIdentityClient, onElectronCloudAnswer } = await import('../../../../apps/desktop/electron/supabase')
const { notifyRendererCloudAnswer } = await import('../../../../apps/desktop/electron/ipc-bridge')

let stop = () => {}
beforeEach(() => {
  net.sent.length = 0
  // As desktop-ready-stages wires it.
  stop = onElectronCloudAnswer(notifyRendererCloudAnswer)
})
afterEach(() => stop())

it('every HTTP answer of a main-process client, 200 or 500, goes to the renderer; a network failure sends nothing', async () => {
  const client = makeIdentityClient('token')
  net.next = 'answer'
  await client.from('agent_scheduled_tasks').select('id')
  await client.from('agent_scheduled_tasks').select('id')
  expect(net.sent).toEqual(['app:cloud-answered', 'app:cloud-answered'])
  net.next = 'error'
  await client.from('agent_scheduled_tasks').select('id')
  expect(net.sent).toHaveLength(3)
  net.next = 'down'
  await client.from('agent_scheduled_tasks').select('id').then(() => undefined, () => undefined)
  expect(net.sent).toHaveLength(3)
})

it('the retired-assistant binding read is a main-process client like the rest: its answer goes to the renderer', async () => {
  const { isRetiredAssistantAgent } = await import('../../../../apps/desktop/electron/sessionpage/retired-assistant')
  net.next = 'answer'
  await isRetiredAssistantAgent({ accessToken: 'token' }, 'agent-1').catch(() => undefined)
  expect(net.sent).toEqual(['app:cloud-answered'])
})

// One way for the desktop's main process to make a cloud client (electron/supabase.ts): every answer is observed there.
// The headless server (electron/server) has no renderer to tell.
it('no main-process file builds a cloud client of its own outside the factory', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs')
  const { join, relative } = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const root = fileURLToPath(new URL('../../../../apps/desktop/electron/', import.meta.url))
  const own: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (name === 'node_modules' || name === 'server') continue
      if (statSync(path).isDirectory()) { walk(path); continue }
      if (!/\.ts$/.test(name) || /\.test\.ts$/.test(name) || relative(root, path) === 'supabase.ts') continue
      if (readFileSync(path, 'utf8').includes('createGuguSupabaseClient(')) own.push(relative(root, path))
    }
  }
  walk(root)
  expect(own).toEqual([])
})
