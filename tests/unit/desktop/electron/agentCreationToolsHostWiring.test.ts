import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

it('lists the current agent creation tools on each request', () => {
  const listAgentCreationTools = vi.fn(() => [{ id: 'tool' }])
  const ipcMain = { handle: vi.fn((_channel: string, _request: () => unknown) => {}) }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/agent-creation-tools-ipc.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(`${outputText}\nexports.registerAgentCreationToolsIpc()`, {
    exports: {}, require: () => ({ ipcMain, listAgentCreationTools, handleIpc: (ipc: { handle: (...a: never[]) => void }, channel: never, handler: never) => ipc.handle(channel, handler) }),
  })
  const [channel, request] = ipcMain.handle.mock.calls[0]
  expect(channel).toBe('agent-creation-tools:list')
  expect(listAgentCreationTools).not.toHaveBeenCalled()
  expect(request()).toEqual([{ id: 'tool' }])
  const updated = [{ id: 'new tool' }]
  listAgentCreationTools.mockReturnValueOnce(updated)
  expect(request()).toBe(updated)
  expect(listAgentCreationTools).toHaveBeenCalledTimes(2)
})
