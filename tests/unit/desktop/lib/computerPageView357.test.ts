import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ nativeImage: {} }))
vi.mock('@main/core/browser/leased-page-protocol', () => ({ leasePageProtocol: () => ({ protocol: { send, close: vi.fn() }, cleanup: vi.fn() }) }))

import { computerPageView } from '@main/core/browser/computer-page-view'

describe('working a page', () => {
  it('says why a field did not take a value, and types nothing anywhere else', async () => {
    send.mockImplementation(async (method: string) => {
      if (method === 'Accessibility.getFullAXTree') return { nodes: [
        { nodeId: '1', ignored: false, role: { value: 'RootWebArea' }, childIds: ['2'], backendDOMNodeId: 1 },
        { nodeId: '2', parentId: '1', ignored: false, role: { value: 'combobox' }, name: { value: 'Tea' }, backendDOMNodeId: 2 },
      ] }
      if (method === 'DOM.resolveNode') return { object: { objectId: 'tea' } }
      if (method === 'Runtime.callFunctionOn') return { result: { type: 'object', subtype: 'error', description: 'Error: No such option: Green, Oolong\n    at HTMLSelectElement.<anonymous>' }, exceptionDetails: { text: 'Uncaught' } }
      return {}
    })
    const page = Object.assign(new EventEmitter(), { getTitle: () => 'Tea', getURL: () => 'https://tea.example/', isDestroyed: () => false, isLoadingMainFrame: () => false })
    const view = computerPageView(page as never, { ready: Promise.resolve(), capture: async () => ({}) })
    const signal = new AbortController().signal
    const index = Number(/(\d+) combobox "Tea"/.exec(await view.act({ kind: 'ax', full: true }, signal) as string)![1])
    await expect(view.act({ kind: 'value', index, text: 'Black' }, signal)).rejects.toThrow(/^No such option: Green, Oolong$/)
    expect(send.mock.calls.map(([method]) => method)).not.toContain('Input.insertText')
  })
})
