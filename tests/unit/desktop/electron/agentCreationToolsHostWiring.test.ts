import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

it('lists the current agent creation tools on each request', () => {
  const listAgentCreationTools = vi.fn(() => [{ id: 'tool' }])
  const ipcMain = { handle: vi.fn((_channel: string, _request: () => unknown) => {}) }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const wiring = source.split('\n').find(line => line.startsWith("ipcMain.handle('agent-creation-tools:list',"))
  if (!wiring) throw new Error('Missing agent creation tools IPC')
  runInNewContext(wiring, { ipcMain, listAgentCreationTools })
  const [channel, request] = ipcMain.handle.mock.calls[0]
  expect(channel).toBe('agent-creation-tools:list')
  expect(listAgentCreationTools).not.toHaveBeenCalled()
  expect(request()).toEqual([{ id: 'tool' }])
  const updated = [{ id: 'new tool' }]
  listAgentCreationTools.mockReturnValueOnce(updated)
  expect(request()).toBe(updated)
  expect(listAgentCreationTools).toHaveBeenCalledTimes(2)
})
