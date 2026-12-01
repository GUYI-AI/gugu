import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Frame = object
type Sender = { id: number; mainFrame: Frame }
type Event = { sender: Sender; senderFrame?: Frame | null }

function setup() {
  const inspectHtmlPreviewAnnotation = vi.fn(() => ({ target: 'selected' }))
  const ipcMain = { handle: vi.fn((_channel: string, _handler: (event: Event, request: unknown) => unknown) => {}) }
  const HTML_PREVIEW_ANNOTATION_CHANNEL = 'preview-annotation'
  const source = readFileSync(new URL('../../../../apps/desktop/electron/app-services-ipc.ts', import.meta.url), 'utf8')
  const start = source.indexOf('  ipcMain.handle(HTML_PREVIEW_ANNOTATION_CHANNEL,')
  const end = source.indexOf('  ipcMain.handle(RENDERER_LOG_CHANNEL,', start)
  if (start < 0 || end < 0) throw new Error('Missing HTML preview annotation handler')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(outputText, { ipcMain, HTML_PREVIEW_ANNOTATION_CHANNEL, deps: { inspectHtmlPreviewAnnotation } })
  const [channel, handler] = ipcMain.handle.mock.calls[0]
  return { channel, handler, inspectHtmlPreviewAnnotation }
}

describe('HTML preview annotation host guard', () => {
  it('passes a host frame request and its sender ID to the browser service', () => {
    const f = setup()
    const mainFrame = { routingId: 1 }
    const args = { frameName: 'preview' }
    expect(f.channel).toBe('preview-annotation')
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
})
