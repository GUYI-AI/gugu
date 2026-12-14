// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const failed = vi.hoisted(() => vi.fn())
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: failed }) }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: {}, events: { on: vi.fn() } }))
vi.mock('@renderer/features/sessions/workspace-backend/workspace-backend', () => ({
  workspaceRpc: () => ({ files: { readFile: async () => ({ success: true, data: { content: 'hello' } }) } }),
}))
beforeEach(() => { vi.resetModules(); failed.mockClear() })
afterEach(() => {
  vi.doUnmock('@/lib/connection')
  vi.doUnmock('@/lib/connection/clock')
  vi.doUnmock('@/lib/supabase')
  vi.restoreAllMocks()
})

const unavailable = () => { throw new Error('chunk not ready') }

it('tries the presence listener import again for the next subscriber', async () => {
  const { subscribeAgentPresenceChanges } = await import('@/lib/agentPresenceStore')
  vi.doMock('@/lib/connection', unavailable)
  const off = subscribeAgentPresenceChanges('sample')
  await vi.waitFor(() => expect(failed).toHaveBeenCalled())
  off()
  const listen = vi.fn()
  vi.doMock('@/lib/connection', () => ({ listen }))
  const stop = subscribeAgentPresenceChanges('sample')
  try { await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce()) } finally { stop() }
})

it('loads the presence client on the next read after the import fails', async () => {
  // As the clock: a key that failed waits for its turn (never comes here) until done.
  const turns = new Set<string>()
  const requests = {
    done: (key: string) => { turns.delete(key) },
    waiting: (key: string) => turns.has(key),
    failed: (key: string) => { turns.add(key); failed() },
  }
  vi.doMock('@/lib/connection/clock', async original => ({ ...await original<object>(), requests }))
  const { subscribeAgentPresence } = await import('@/lib/agentPresenceStore')
  vi.doMock('@/lib/supabase', unavailable)
  const off = subscribeAgentPresence('first', vi.fn())
  await vi.waitFor(() => expect(failed).toHaveBeenCalled())
  off()
  const rpc = vi.fn(async () => ({ data: { results: { second: { status: 'not_found' } } } }))
  vi.doMock('@/lib/supabase', () => ({ dataClient: { schema: () => ({ rpc }) } }))
  const stop = subscribeAgentPresence('second', vi.fn())
  try { await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce()) } finally { stop() }
})

it('retrieves the face for the same slug after a failed asset load', async () => {
  const { loadFace } = await import('@/lib/expertFace')
  vi.doMock('@/assets/expert-faces/bd.svg?raw', unavailable)
  await expect(loadFace('bd')).rejects.toThrow()
  vi.doMock('@/assets/expert-faces/bd.svg?raw', () => ({ default: 'face' }))
  const retried = loadFace('bd')
  expect(await retried).toBe('face')
  expect(loadFace('bd')).toBe(retried)
})

it('loads the terminal again if one addon failed to initialize', async () => {
  vi.doMock('@xterm/xterm', () => ({ Terminal: class {} }))
  vi.doMock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
  const addon = vi.fn(() => class {}).mockImplementationOnce(unavailable)
  vi.doMock('@xterm/addon-webgl', () => ({ get WebglAddon() { return addon() } }))
  const { loadXterm } = await import('@renderer/lib/pty/pty')
  await expect(loadXterm()).rejects.toThrow()
  const retried = loadXterm()
  await retried
  expect(loadXterm()).toBe(retried)
  expect(addon).toHaveBeenCalledTimes(2)
})

it('retries the text model import on the same registry', async () => {
  const { TextModelRegistry } = await import('@renderer/lib/text-model/model-registry')
  const registry = new TextModelRegistry()
  const load = () => registry.registerModel('project', 'workspace', '/sample', 'a.txt', 'text', 'disk')
  vi.doMock('@renderer/lib/text-model/text-model', unavailable)
  await expect(load()).rejects.toThrow()
  vi.doMock('@renderer/lib/text-model/text-model', () => ({ TextModel: class {} }))
  expect(await load()).toContain('a.txt')
})
