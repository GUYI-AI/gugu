// @vitest-environment jsdom
import { act, type MouseEvent } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OPENED_FILE_MAX_BYTES, REMOTE_WORKSPACE_CHUNK_BYTES } from '@gugu/session-core/session-record/contract'
import { useOpenedOutputOpener } from '../../../apps/desktop/src/components/session-watch/opened-output-opener'
import { ToastContext } from '../../../apps/desktop/src/components/toastContext'
import { clickElement, createNode, createReactHarness } from '../../support/testHarness'

const m = vi.hoisted(() => ({ read: vi.fn(), saveFile: vi.fn(), saveStream: vi.fn(), toast: vi.fn(), notify: vi.fn(), dismiss: vi.fn() }))
vi.mock('../../../apps/desktop/src/platform', () => ({ platform: { kind: 'capacitor', capabilities: { readingZoomMemory: false }, saveFile: m.saveFile, saveStream: m.saveStream } }))
vi.mock('../../../apps/desktop/src/lib/notices', () => ({ notify: m.notify, dismissNotice: m.dismiss }))
vi.mock('../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => true, readMobileShell: () => true }))
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  readOpenedFileChunk: m.read,
  SessionpageRpcError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))

type Said = { key?: string; title?: string; description?: string; waiting?: boolean; action?: { label: string; onClick: () => void }; onDismiss?: () => void }
type Source = { size: number; contentType: string; stream(): AsyncIterable<Uint8Array> }
let h: ReturnType<typeof createReactHarness>
const chunk = { size: 3, etag: 'immutable-1', data: 'YWJj' }
const temporary = () => Object.assign(new Error('temporary read failure'), { status: 503 })
/** What the native save was handed, byte for byte as it arrived. */
let written: number
const consume = async (source: Source) => { for await (const part of source.stream()) written += part.length; return { saved: true } }
const said = () => m.notify.mock.calls.map(([notice]) => notice as Said)
const last = () => said().at(-1)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); vi.setSystemTime(0)
  vi.resetAllMocks(); written = 0; m.read.mockResolvedValue(chunk); m.saveStream.mockImplementation(consume)
  h = createReactHarness()
})
afterEach(() => {
  // A save still running is cancelled, so the next test's tap is its own.
  for (const notice of said()) notice.action?.onClick()
  h.cleanup(); vi.useRealTimers()
})

function Fixture() {
  const { openFile, handlers, panel } = useOpenedOutputOpener({ deviceId: 'device', sessionId: 'task', onQuote: vi.fn(), readFileChunk: m.read })
  return createNode('div', {}, createNode('button', { onClick: () => openFile('/workspace/report.txt') }, 'open preview'), createNode('button', {
    onClick: (event: MouseEvent<HTMLButtonElement>) => handlers.onOutputMenu?.({ output: { kind: 'file', path: '/workspace/report.txt' }, itemId: 'output', anchor: event.currentTarget }),
  }, 'file menu'), panel)
}
async function render() { await h.render(createNode(ToastContext.Provider, { value: { toast: m.toast } }, createNode(Fixture))) }
const press = (label: string, within: ParentNode = h.container) => clickElement([...within.querySelectorAll('button')].find(button => button.textContent === label)!)
async function download() {
  await press('file menu')
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(element => element.textContent === '下载')
  expect(item).toBeDefined()
  await clickElement(item!)
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const panel = () => document.querySelector('[data-testid="message-file-preview-panel"]')

it('says the download at once, keeps it through a 60-second outage, then saves once and says so', async () => {
  m.read.mockImplementation(async () => { if (Date.now() < 60_000) throw temporary(); return chunk })
  await render(); await download()
  expect(last()).toMatchObject({ title: '正在下载…', description: 'report.txt', waiting: true })
  expect(panel()).toBeNull()
  await advance(59_999)
  expect(m.toast).not.toHaveBeenCalled(); expect(m.saveStream).not.toHaveBeenCalled()
  await advance(10_001)
  expect(m.saveStream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ size: 3 }), 'report.txt', expect.anything(), expect.any(AbortSignal), expect.any(Function))
  expect(written).toBe(3)
  expect(last()).toMatchObject({ title: '已保存', description: 'report.txt', tier: 'success' })
  expect(m.toast).not.toHaveBeenCalled()
})

it('a second tap while it downloads starts nothing', async () => {
  let resolve!: (value: typeof chunk) => void
  m.read.mockImplementation(() => new Promise<typeof chunk>(done => { resolve = done }))
  await render(); await download(); await download()
  expect(m.read).toHaveBeenCalledOnce()
  await act(async () => { resolve(chunk) }); await advance(0)
  expect(m.saveStream).toHaveBeenCalledOnce()
  // Done: the next tap is a new download.
  m.read.mockResolvedValue(chunk)
  await download(); await advance(0)
  expect(m.saveStream).toHaveBeenCalledTimes(2)
})

it('reports one final failure after 90 seconds and takes the progress notice down', async () => {
  m.read.mockRejectedValue(temporary())
  await render(); await download(); await advance(89_999)
  expect(m.toast).not.toHaveBeenCalled()
  await advance(1)
  expect(m.toast).toHaveBeenCalledExactlyOnceWith('无法保存此文件，请重试。', 'error', expect.any(String))
  expect(m.dismiss).toHaveBeenCalledWith(last()!.key)
  await advance(100_000)
  expect(m.toast).toHaveBeenCalledOnce(); expect(m.saveStream).not.toHaveBeenCalled()
})

it('does not retry a 403', async () => {
  m.read.mockRejectedValue(Object.assign(new Error('forbidden'), { status: 403 }))
  await render(); await download()
  expect(m.read).toHaveBeenCalledOnce(); expect(m.toast).toHaveBeenCalledOnce()
  expect(m.saveStream).not.toHaveBeenCalled()
})

it('closing the notice only puts it away: the download goes on, quietly, and says how it ended', async () => {
  m.read.mockRejectedValueOnce(temporary())
  await render(); await download()
  await act(async () => { last()!.onDismiss!() })
  const before = said().length
  await advance(500)
  expect(m.saveStream).toHaveBeenCalledOnce()
  expect(said().slice(before)).toEqual([expect.objectContaining({ title: '已保存', description: 'report.txt' })])
})

it('a download whose notice was closed still says that it failed', async () => {
  m.read.mockRejectedValue(temporary())
  await render(); await download()
  await act(async () => { last()!.onDismiss!() })
  await advance(90_000)
  expect(m.toast).toHaveBeenCalledExactlyOnceWith('无法保存此文件，请重试。', 'error', expect.any(String))
})

it('asking for the same file again brings its closed notice back, with its Cancel, and starts nothing', async () => {
  m.read.mockRejectedValue(temporary())
  await render(); await download()
  await act(async () => { last()!.onDismiss!() })
  const before = said().length
  await download()
  expect(m.read).toHaveBeenCalledOnce()
  expect(said().slice(before)).toEqual([expect.objectContaining({ title: '正在下载…', description: 'report.txt', action: expect.objectContaining({ label: '取消' }) })])
})

it('Cancel abandons the download without a save or a failure, and the next tap starts over', async () => {
  m.read.mockRejectedValue(temporary())
  await render(); await download()
  await act(async () => { last()!.action!.onClick() })
  expect(m.dismiss).toHaveBeenCalledWith(last()!.key)
  await advance(100_000)
  expect(m.read).toHaveBeenCalledOnce(); expect(m.saveStream).not.toHaveBeenCalled(); expect(m.toast).not.toHaveBeenCalled()
  m.read.mockResolvedValue(chunk)
  await download(); await advance(0)
  expect(m.saveStream).toHaveBeenCalledOnce()
})

it('offers no Cancel once the system has the bytes', async () => {
  let finish!: (value: { saved: boolean }) => void
  m.saveStream.mockImplementation((_source, _name, _leave, _signal, handedOver: () => void) => { handedOver(); return new Promise(done => { finish = done }) })
  await render(); await download(); await advance(0)
  expect(last()).toMatchObject({ waiting: true, description: 'report.txt' })
  expect(last()!.action).toBeUndefined()
  await act(async () => { finish({ saved: true }) })
  expect(last()).toMatchObject({ title: '已保存' })
})

it('goes on after the page is left: the notice is the download\'s', async () => {
  m.read.mockRejectedValueOnce(temporary())
  await render(); await download(); await h.render(null); await advance(500)
  expect(m.saveStream).toHaveBeenCalledOnce(); expect(last()).toMatchObject({ title: '已保存' })
})

it('reports a failed system save once without retrying that side effect', async () => {
  m.saveStream.mockRejectedValue(new Error('native save failed'))
  await render(); await download(); await advance(100_000)
  expect(m.read).toHaveBeenCalledOnce(); expect(m.saveStream).toHaveBeenCalledOnce(); expect(m.toast).toHaveBeenCalledOnce()
})

it('a file too large to preview says so, and downloads whole from the same page', async () => {
  const size = OPENED_FILE_MAX_BYTES + 5
  m.read.mockImplementation(async ({ offset, length }: { offset: number; length: number }) =>
    ({ size, etag: 'video', data: btoa('a'.repeat(Math.min(length, REMOTE_WORKSPACE_CHUNK_BYTES, size - offset))) }))
  await render(); await press('open preview'); await advance(0)
  expect(panel()?.textContent).toContain('手机上不能直接预览')
  expect(panel()?.textContent).toContain('20.0 MB')
  await press('下载', panel()!); await advance(0)
  await vi.waitFor(() => expect(last()).toMatchObject({ title: '已保存' }), { timeout: 30_000 })
  expect(written).toBe(size)
  expect(said().some(notice => notice.description === 'report.txt · 请让咕咕留在前台')).toBe(true)
  expect(said().map(notice => notice.title)).toContain('正在下载… 100%')
  expect(m.saveFile).not.toHaveBeenCalled()
}, 60_000)

it('says which computer needs updating when it still refuses large files', async () => {
  m.read.mockRejectedValue(Object.assign(new Error('too large'), { code: 'too_large' }))
  const { SessionpageRpcError } = await import('../../../apps/desktop/src/components/session-watch/sessionpage-rpc')
  m.read.mockRejectedValue(new SessionpageRpcError('too_large' as never, 'too large'))
  await render(); await download(); await advance(0)
  expect(m.toast).toHaveBeenCalledExactlyOnceWith('无法保存此文件，请重试。', 'error', '那台电脑上的咕咕版本较旧，更新后才能下载大文件。')
})

it('resumes the preview at the interrupted chunk after the real 512 KiB boundary without restarting its progress', async () => {
  const first = 'a'.repeat(512 * 1024), tail = 'complete'
  let interrupted = false
  m.read.mockImplementation(async ({ offset }: { offset: number }) => {
    if (!offset) return { size: first.length + tail.length, etag: 'same-file', data: btoa(first) }
    if (!interrupted) { interrupted = true; throw Object.assign(new Error('window closed'), { code: 'unreachable' }) }
    return { size: first.length + tail.length, etag: 'same-file', data: btoa(tail) }
  })
  await render(); await press('open preview'); await advance(0)
  expect(panel()?.textContent).toContain('512')
  expect(panel()?.textContent).not.toContain('没能从那台电脑取到')
  await advance(500)
  expect(m.read.mock.calls.map(([request]) => request.offset)).toEqual([0, first.length, first.length])
  expect(panel()?.textContent).not.toContain('没能从那台电脑取到')
  expect(m.saveFile).not.toHaveBeenCalled()
})
