import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { desktopIpc } from '../../../../apps/desktop/src/platform/desktopIpc'

type Frame = object
type Sender = { id: number; mainFrame: Frame }
type Event = { sender: Sender; senderFrame?: Frame | null }

function setup() {
  const inspectHtmlPreviewAnnotation = vi.fn(() => ({ target: 'selected' }))
  const ipcMain = { handle: vi.fn((_channel: string, _handler: (event: Event, request: unknown) => unknown) => {}) }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/html-preview-annotation-ipc.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(`${outputText}\nexports.registerHtmlPreviewAnnotationIpc()`, {
    exports: {}, require: () => ({ ipcMain, inspectHtmlPreviewAnnotation, handleIpc: (ipc: { handle: (...a: never[]) => void }, channel: never, handler: never) => ipc.handle(channel, handler) }),
  })
  const [channel, handler] = ipcMain.handle.mock.calls[0]
  return { channel, handler, inspectHtmlPreviewAnnotation }
}

describe('HTML preview annotation host guard', () => {
  it('passes a host frame request and its sender ID to the browser service', () => {
    const f = setup()
    const mainFrame = { routingId: 1 }
    const args = { frameName: 'preview' }
    expect(f.channel).toBe('gugu:html-preview-annotation')
    expect(f.handler({ sender: { id: 19, mainFrame }, senderFrame: mainFrame }, args)).toEqual({ target: 'selected' })
    expect(f.inspectHtmlPreviewAnnotation).toHaveBeenCalledExactlyOnceWith(args, 19)
  })

  it('rejects missing and non-host frames before inspecting a preview', () => {
    const f = setup()
    const sender = { id: 19, mainFrame: { routingId: 1 } }
    expect(() => f.handler({ sender, senderFrame: null }, {})).toThrow('HTML preview requires the host window')
    expect(() => f.handler({ sender, senderFrame: { routingId: 1 } }, {})).toThrow('HTML preview requires the host window')
    expect(f.inspectHtmlPreviewAnnotation).not.toHaveBeenCalled()
  })

  it('passes the same request and response through the desktop client', async () => {
    const f = setup()
    const mainFrame = { routingId: 1 }
    const request = {
      windowName: 'main', frameName: 'preview', url: 'blob:preview', bounds: { x: 1, y: 2, width: 30, height: 40 },
      query: { x: 5, y: 6, width: 1, height: 1 }, capture: false,
    }
    const invoke = vi.fn(async (channel: string, args: unknown) => {
      if (channel !== f.channel) throw new Error('Unexpected IPC channel')
      return f.handler({ sender: { id: 19, mainFrame }, senderFrame: mainFrame }, args)
    })
    vi.stubGlobal('window', { electronAPI: { invoke, eventOn: vi.fn() } })
    try {
      await expect(desktopIpc()!.rpc['gugu:html-preview-annotation'](request)).resolves.toEqual({ target: 'selected' })
      expect(invoke).toHaveBeenCalledExactlyOnceWith('gugu:html-preview-annotation', request)
      expect(f.inspectHtmlPreviewAnnotation).toHaveBeenCalledExactlyOnceWith(request, 19)
    } finally { vi.unstubAllGlobals() }
  })
})
