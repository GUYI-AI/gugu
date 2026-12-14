// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { Markdown } from '@/components/markdown/Markdown'
import { renderer } from '@/session/app-runtime/markdown-entry'

const calls = vi.hoisted(() => ({
  caches: vi.fn(), highlight: vi.fn(), highlighter: vi.fn(), paint: vi.fn(), error: vi.fn(),
}))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: calls.error }) }))
vi.mock('@gugu/session-chat-ui/caches', () => ({ createSharedCaches: calls.caches }))
vi.mock('@gugu/session-chat-ui/highlight', () => ({
  highlightCodeBlocks: calls.highlight, createDefaultHighlighter: calls.highlighter, paintHighlight: calls.paint,
}))
vi.mock('@gugu/session-chat-ui/markdown-figures', () => ({ layFigures: vi.fn(), drawFigures: () => () => {} }))

const source = '~~~js\nconst a = 1\n~~~'
const failure = new Error('not ready')
function fail() { throw failure }

it('retries shared code caches on the next Markdown render', async () => {
  calls.caches.mockImplementationOnce(fail).mockReturnValue({})
  const ui = createReactHarness()
  try {
    await ui.render(createNode(Markdown, { content: source, trust: 'document' }))
    await vi.dynamicImportSettled()
    expect(ui.container.textContent).toContain('const a')
    await ui.render(createNode(Markdown, { content: source + '\n', trust: 'document' }))
    await vi.dynamicImportSettled()
    expect(calls.caches).toHaveBeenCalledTimes(2)
    expect(calls.highlight).toHaveBeenCalled()
    expect(calls.error).toHaveBeenCalledWith({ error: failure }, expect.any(String))
  } finally { ui.cleanup() }
})

it('retries the App page highlighter after the first factory call fails', async () => {
  calls.highlighter.mockImplementationOnce(fail).mockReturnValue({ highlight: () => ({}) })
  const reportError = vi.fn(async () => {})
  const render = renderer({ reportError } as never)
  const root = document.body.appendChild(document.createElement('article'))
  try {
    render(root, source)
    await vi.dynamicImportSettled()
    expect(root.textContent).toContain('const a')
    render(root, source)
    await vi.dynamicImportSettled()
    expect(calls.highlighter).toHaveBeenCalledTimes(2)
    expect(calls.paint).toHaveBeenCalled()
    expect(reportError).toHaveBeenCalledWith(failure.message)
  } finally { root.remove() }
})
