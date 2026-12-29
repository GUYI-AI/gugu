// @vitest-environment jsdom
// #7238: the 群文件夹 App names a markdown file's places by their lines, and a pill opens the file there. Judged on
// the real app.js and the real CodeMirror (bound by a stand-in that puts the file's text in): a right click is the host's
// file menu (`gugu.showContextMenu` with `file`, API 68), told what is picked — each range a place `at: { lines, h }`, the
// host's Quote Selection making them pills; a selection in the preview is placed by the lines its blocks were written on; a
// pill's link marks its lines in the source and the preview, found again when the file changed above them (and said),
// and only said when the lines themselves changed. A place is the file's it came for; a JSON file's cite stays a quote.
// The preview is a stand-in that marks lines as gugu.markdown's `sourceLines` does (judged in markdown-entry.test.ts).
// Every wait is on a fact (until), not a clock.
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { canonicalPath, FilesRuntime } from '@gugu/session-core/files'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { destroyCodeMirror } from '../../../support/destroyCodeMirror'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { importPageScript } from '../../../support/pageScript'
// @ts-expect-error — 内置 App 是不经构建的纯 ES module,没有类型;运行时 import 可用。
import { fingerprint } from '../../../../apps/desktop/preinstalled-apps/workspace/lines.js'
import { until } from '../../../support/awaitCondition'
import { documentToHtml } from '../../../../packages/session-chat-ui/src/core/markdown/to-html'
import { watchFeed } from '../../../../apps/desktop/electron/session/main/core/extension-file-runtime'
import { filesApi } from '../../../../apps/desktop/src/session/app-runtime/create-gugu-files'
import type { GuguHost } from '../../../../apps/desktop/src/session/app-runtime/host'
import type { ExtensionFileChangeBatch } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'

const { acquire } = vi.hoisted(() => ({ acquire: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/session/main/core/runtime/runtime-manager', () => ({ runtimeManager: { acquire } }))
vi.mock('../../../../apps/desktop/electron/session/main/lib/logger', () => ({ log: { info: vi.fn() } }))

const TEXT = ['# 发布计划', '', '目标：十月上线', '负责人：小王', '', '## 风险', '- 支付接口可能延期', '', '- 甲：Api 文档，API 冻结', '- 乙'].join('\n')
const entry = {
  id: 'plan', chat: 'chat-1', name: 'plan.md', displayName: 'plan', contentType: 'text/markdown', type: 'text', size: 9,
  createdAt: null, updatedAt: null, createdBy: null, sourceMessageIds: [],
}
let changed: (event: { local: boolean; entry?: true }) => void = () => {}
let statusChanged: (status: string) => void = () => {}
const file = {
  entry,
  type: 'text',
  readOnly: false,
  status: 'online',
  saved: true,
  text: TEXT,
  onChange: vi.fn((handler: (event: { local: boolean; entry?: true }) => void) => {
    changed = handler
    return () => {}
  }),
  onStatus: vi.fn((handler: (status: string) => void) => {
    statusChanged = handler
    return () => {}
  }),
  close: vi.fn(),
  presence: { self: { userId: 'u2', color: '' }, others: [], onChange: () => () => {}, set: () => {} },
}

// One block per run of lines between blank lines, saying its lines (1-based) as `sourceLines` does — a run of list
// lines a list whose items say theirs too — and each line's words theirs (`data-file-source-start` / `-end`).
const md = {
  render: vi.fn((element: Element, text: string) => {
    if (text === SESSION_TEXT) {
      element.innerHTML = `<div class="gg-md">${documentToHtml(text, { trust: 'chat', sourceLines: true })}</div>`
      return
    }
    const blocks: string[] = []
    let start = 0
    const lines = text.split('\n')
    const words = (line: string, n: number) => `<span data-file-source-start="${n}" data-file-source-end="${n}">${line}</span>`
    lines.forEach((line, i) => {
      if (line.trim() && (i === 0 || !lines[i - 1]!.trim())) start = i + 1
      if (!line.trim() || (i < lines.length - 1 && lines[i + 1]!.trim())) return
      const run = lines.slice(start - 1, i + 1)
      blocks.push(run.every((l) => l.startsWith('- '))
        ? `<ul data-line="${start}-${i + 1}">${run.map((l, k) => `<li data-line="${start + k}-${start + k}">${words(l.slice(2), start + k)}</li>`).join('')}</ul>`
        : `<p data-line="${start}-${i + 1}">${run.map((l, k) => words(l, start + k)).join(' ')}</p>`)
    })
    element.innerHTML = `<div class="gg-md">${blocks.join('')}</div>`
  }),
}
// A JSON file: shown as its indented text.
const config = {
  data: { a: '**粗**', b: '# 不是标题' },
  transact: vi.fn((edit: () => void) => edit()),
  ...file, entry: { ...entry, id: 'cfg', name: 'cfg.json', contentType: 'application/json', type: 'json' }, type: 'json',
  toJSON: () => ({ ...config.data }), onChange: () => () => {}, onStatus: () => () => {},
}
// Another markdown file, opened as itself (its text, when it is opened, as plan's).
// A chat's .txt, live text that is not markdown.
const notes = { ...file, entry: { ...entry, id: 'notes', name: 'notes.txt', contentType: 'text/plain' }, text: 'one\ntwo: the Blue Heron\nthree', onChange: () => () => {}, onStatus: () => () => {} }
const slowFile = () => ({ ...file, entry: { ...entry, id: 'slow', name: 'slow.md' }, text: file.text, onChange: () => () => {}, onStatus: () => () => {} })
const WS = 'session:11111111-1111-4111-8111-111111111111'
const sessionEntry = { ...entry, id: 'docs/proof.md', name: 'proof.md', chat: undefined, workspace: WS }
// A session's file, its preview drawn by the real markdown pipeline (soft line breaks and all).
const SESSION_TEXT = ['# 证明', '', '设 a 为偶数', '则 a² 为偶数', '', '- 引理一', '- 引理二'].join('\n')
const sessionFile = { ...file, entry: sessionEntry, text: SESSION_TEXT, onChange: () => () => {}, onStatus: () => () => {} }
// A session's code file: not a live document, read whole and shown as code.
const CODE = ['def is_bounded(seq, limit):', '    """__doc__: past N it stays near the limit."""', '    n = first_index_within(seq, limit, eps=1)', '    head = max(abs(x) for x in seq[:n])  # *the* head', '    return max(head, abs(limit) + 1)'].join('\n')
const codeEntry = { ...sessionEntry, id: 'src/bound.py', name: 'bound.py', contentType: 'text/x-python' }
const sessionWorkspace = { id: WS, sessionId: '11111111-1111-4111-8111-111111111111', root: '/project', name: 'Project' }
const ctxOf = (id: string) => ({ tabId: 'fixture-file-tab', chat: { id: 'chat-1', name: 'G', kind: 'group', groupId: 'chat-1' }, locale: 'en', capabilities: ['files:read', 'files:write'],
  ...(id === sessionEntry.id || id === codeEntry.id ? { file: { workspace: WS, id }, workspace: sessionWorkspace } : { file: { chat: 'chat-1', id } }) })
let link: (event: { type: 'link'; tab: string; path: string; query: Record<string, string>; file: string | null }) => void = () => {}
let contextChanged: (ctx: ReturnType<typeof ctxOf>) => void = () => {}
let command: (id: string) => void = () => {}
const gugu = {
  onCommand: (handler: typeof command) => { command = handler },
  linkTo: vi.fn(async ({ file }: { file: { id: string } }) => `gugu-file://${file.id}`),
  setTabTitle: vi.fn(async () => {}),
  setTabDirty: vi.fn(async (_id: string, _dirty: boolean) => {}),
  getContext: vi.fn(async () => ctxOf('plan')),
  onContextChanged: vi.fn((handler: typeof contextChanged) => {
    contextChanged = handler
    return () => {}
  }),
  onLink: vi.fn((handler: typeof link) => {
    link = handler
    return () => {}
  }),
  dispatch: vi.fn(async (_text: string, _options: unknown) => ({ to: { chat: 'g-1' } })),
  showContextMenu: vi.fn(async (_menu: unknown) => null),
  // The host's own kit: a code file's view needs all of it.
  codemirror: vi.fn(async () => (await import('../../../../apps/desktop/src/session/app-runtime/codemirror-entry')).codemirror),
  markdown: vi.fn(async () => md),
  // The file's text in the editor, as the binding puts it there.
  bind: {
    codemirror: vi.fn((view: EditorView, f: typeof file) => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: f.text } })
      return () => {}
    }),
  },
  files: {
    // A working copy's unsaved edits kept on its machine (`gugu.files.draft`): none.
    draft: vi.fn(async (): Promise<string | null> => null),
    draftWithBase: vi.fn(async () => null),
    readText: vi.fn(async (_ref: { id: string }) => ({ entry: codeEntry, content: CODE, exact: true })),
    writeText: vi.fn(async (_entry: unknown, _text: string) => {}),
    onChanged: vi.fn((..._args: Parameters<ReturnType<typeof filesApi>['onChanged']>) => () => {}),
    viewPreferences: vi.fn(async () => ({ showAppData: false })), list: vi.fn(async () => [entry]), open: vi.fn(async (handle: { id: string }): Promise<unknown> => (handle.id === sessionEntry.id ? sessionFile : handle.id === 'cfg' ? config : handle.id === 'slow' ? slowFile() : handle.id === 'notes' ? notes : file)) },
}

const $ = (id: string) => document.getElementById(id) as HTMLElement
const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!
const line = (n: number) => view().state.doc.line(n)
const select = (...ranges: [number, number][]) => view().dispatch({ selection: EditorSelection.create(ranges.map(([from, to]) => EditorSelection.range(from, to))) })
const marked = (cls: string) => [...document.querySelectorAll('.cm-line')].flatMap((l, i) => (l.classList.contains(cls) ? [i + 1] : []))
const previewMarked = (cls: string) => [...document.querySelectorAll(`#preview .${cls}`)].map((b) => b.getAttribute('data-line'))
type FileMenu = { x: number; y: number; items: unknown[]; file: unknown; selection?: { text?: string; places?: { at: Record<string, string> }[]; code?: boolean } }
/** A right click on the pane that holds the selection: the host's file menu, told the file and what is picked there. */
async function menuOf(): Promise<FileMenu> {
  gugu.showContextMenu.mockClear()
  const root = $(document.body.classList.contains('picks-in-preview') ? 'preview' : 'editor')
  root.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1, clientY: 1 }))
  expect(gugu.showContextMenu).toHaveBeenCalledOnce()
  return gugu.showContextMenu.mock.calls[0]![0] as FileMenu
}
const placesOf = (menu: FileMenu) => menu.selection?.places?.map(({ at }) => at)
/** The editor's text changed by someone else: the file says so and the preview draws it again. */
async function edit(change: { from: number; to?: number; insert: string }) {
  view().dispatch({ changes: change })
  file.text = view().state.doc.toString()
  md.render.mockClear()
  changed({ local: false })
  await until('the preview is drawn again', () => md.render.mock.calls.length > 0)
}

let leavePage = () => {}
afterAll(() => {
  leavePage()
  destroyCodeMirror(document)
})
beforeAll(async () => {
  // jsdom lays nothing out: a range has no boxes (the selection bar then has no place, as a hidden pane's).
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  const html = readFileSync(resolve(process.cwd(), 'apps/desktop/preinstalled-apps/workspace/index.html'), 'utf8')
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
  vi.stubGlobal('gugu', gugu)
  // @ts-expect-error — 内置 App 是不经构建的纯 ES module,没有类型;运行时 import 可用。
  leavePage = await importPageScript(() => import('../../../../apps/desktop/preinstalled-apps/workspace/app.js'))
  await until('the file is in the editor', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString() === TEXT)
})

beforeEach(() => {
  gugu.dispatch.mockClear()
  select([0, 0])
  document.getSelection()?.removeAllRanges()
})

describe('Cite: pills to the picked lines, and no quote beside them', () => {
  test('a right click is the host file menu, told the selected lines; with nothing selected, no selection', async () => {
    select([line(3).from, line(4).to])
    // The line under the pointer is where the gugu URL points (`place`); what is selected is its own thing.
    expect(await menuOf()).toEqual({ x: 1, y: 1, items: [], file: entry, selection: { text: '目标：十月上线\n负责人：小王', places: [{ at: { lines: '3-4', h: fingerprint('目标：十月上线\n负责人：小王') } }] }, place: { at: expect.objectContaining({ lines: expect.any(String) }) } })
    select([0, 0])
    expect(await menuOf()).toEqual({ x: 1, y: 1, items: [], file: entry, place: { at: expect.objectContaining({ lines: expect.any(String) }) } })
  })

  test('each range of the selection is one place: its lines and their fingerprint', async () => {
    select([line(3).from, line(4).to], [line(7).from + 2, line(7).from + 6])
    expect(placesOf(await menuOf())).toEqual([
      { lines: '3-4', h: fingerprint('目标：十月上线\n负责人：小王') },
      // A phrase inside a line: that line.
      { lines: '7', h: fingerprint('- 支付接口可能延期') },
    ])
  })

  test('picked in the source, the place is the lines the words are on', async () => {
    select([line(6).from, line(7).to])
    expect(placesOf(await menuOf())).toEqual([{ lines: '6-7', h: fingerprint('## 风险\n- 支付接口可能延期') }])
  })

  test('system copy takes a formula once from the Files preview, not the editor or another page', () => {
    const para = document.createElement('p')
    para.innerHTML = documentToHtml('Compute $x^2$ exactly.', { trust: 'chat', sourceLines: true })
    const setData = vi.fn()
    const copy = () => {
      document.getSelection()!.selectAllChildren(para)
      document.dispatchEvent(Object.assign(new Event('copy', { cancelable: true }), { clipboardData: { setData } }))
    }
    try {
      document.body.append(para)
      copy()
      expect(setData).not.toHaveBeenCalled()
      $('preview-doc').append(para)
      copy()
      expect(setData).toHaveBeenCalledExactlyOnceWith('text/plain', 'Compute $x^2$ exactly.')
    } finally { para.remove() }
  })

  test.each([
    ['inside', '$x^2$'],
    ['start', '$x^2$ exactly.'],
    ['end', 'Compute $x^2$'],
  ])('system copy restores the whole formula at the %s of a Files selection', (edge, expected) => {
    const host = document.createElement('div')
    host.innerHTML = documentToHtml('Compute $x^2$ exactly.', { trust: 'chat', sourceLines: true })
    $('preview-doc').append(host)
    try {
      const range = document.createRange()
      range.selectNodeContents(host)
      const glyph = document.createTreeWalker(host.querySelector('.katex-html')!, NodeFilter.SHOW_TEXT).nextNode()!
      if (edge !== 'end') range.setStart(glyph, 0)
      if (edge !== 'start') range.setEnd(glyph, 1)
      const selection = document.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      const setData = vi.fn(), before = range.toString()
      document.dispatchEvent(Object.assign(new Event('copy', { cancelable: true }), { clipboardData: { setData } }))
      expect(setData).toHaveBeenCalledExactlyOnceWith('text/plain', expected)
      expect(selection.getRangeAt(0).toString()).toBe(before)
    } finally { host.remove() }
  })

  test('a selection in the preview is placed by the source lines its ends fall on', async () => {
    const blocks = [...document.querySelectorAll('#preview [data-line]')]
    // From the paragraph on lines 3–4 into the block on lines 6–7 (a heading and its list, no blank line between).
    const [from, to] = [blocks.find((b) => b.getAttribute('data-line') === '3-4')!, blocks.find((b) => b.getAttribute('data-line') === '6-7')!]
    const range = document.createRange()
    range.setStart(from.firstChild!.firstChild!, 0)
    range.setEnd(to.firstChild!.firstChild!, 5)
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    // It ends at the end of line 6 (`## 风险`): the list item on line 7 is not picked.
    expect(placesOf(await menuOf())).toEqual([{ lines: '3-6', h: fingerprint(TEXT.split('\n').slice(2, 6).join('\n')) }])
  })
})

describe('a pill opens the file at its lines', () => {
  const pill = (lines: string, h: string) => link({ type: 'link', tab: 'main', path: '', query: { lines, h }, file: 'plan' })
  const h = fingerprint('目标：十月上线\n负责人：小王')

  test('marked in the source and the preview, until the next press on the file', () => {
    pill('3-4', h)
    expect(marked('cm-found')).toEqual([3, 4])
    expect(previewMarked('md-found')).toEqual(['3-4'])
    expect($('banner').hidden).toBe(true)
    $('editor').dispatchEvent(new Event('pointerdown'))
    expect(marked('cm-found')).toEqual([])
    expect(previewMarked('md-found')).toEqual([])
  })

  test('a list item: that item framed in the preview, not its whole list as well', () => {
    pill('10', fingerprint('- 乙'))
    expect(marked('cm-found')).toEqual([10])
    expect(previewMarked('md-found')).toEqual(['10-10'])
  })

  test('lines added above since: found where they are now, and said', async () => {
    await edit({ from: 0, insert: '新增一行\n\n' })
    pill('3-4', h)
    expect(marked('cm-found')).toEqual([5, 6])
    expect(previewMarked('md-found')).toEqual(['5-6'])
    expect($('banner').textContent).toBe('The cited lines moved: Lines 5–6')
    // Said until the next press: the file's status coming in (saved, as edits land) does not take it away (mac1 A/B
    // 10-15: the first status after a page opened hid it).
    statusChanged('online')
    expect($('banner').hidden).toBe(false)
    $('preview').dispatchEvent(new Event('pointerdown'))
    expect($('banner').hidden).toBe(true)
  })

  test('the lines themselves changed since: said, and nothing marked', async () => {
    const at = view().state.doc.toString().indexOf('小王')
    await edit({ from: at, to: at + 2, insert: '小李' })
    pill('3-4', h)
    expect(marked('cm-found')).toEqual([])
    expect($('banner').textContent).toBe('The cited lines changed since: this is where they were')
  })
})

describe("a link's find= opens the file at its words", () => {
  const find = (query: Record<string, string>) => link({ type: 'link', tab: 'main', path: '', query, file: 'plan' })
  const words = () => [...document.querySelectorAll('.cm-found-text')].map((w) => w.textContent).join('')

  test('the first place they stand: their line marked in the source and the preview, the words themselves too', () => {
    find({ find: '支付接口' })
    const at = marked('cm-found')
    expect(at).toHaveLength(1)
    expect(view().state.doc.line(at[0]!).text).toContain('支付接口')
    expect(words()).toBe('支付接口')
    expect(previewMarked('md-found')).toHaveLength(1)
    expect($('banner').hidden).toBe(true)
    $('editor').dispatchEvent(new Event('pointerdown'))
    expect(marked('cm-found')).toEqual([])
    expect(words()).toBe('')
  })

  test('in the preview, the words within their block are what the page highlights', () => {
    const ranges: Range[] = []
    const css = globalThis.CSS
    vi.stubGlobal('CSS', { ...css, highlights: { set: (_: string, h: { r: Range }) => ranges.push(h.r), delete: () => true } })
    vi.stubGlobal('Highlight', class { r: Range; constructor(r: Range) { this.r = r } })
    try {
      find({ find: '十月上线' })
      expect(ranges.at(-1)?.toString()).toBe('十月上线')
      // As written before case aside, as the source finds them: both sides mark the same words.
      find({ find: 'API' })
      expect(words()).toBe('API')
      expect(ranges.at(-1)?.toString()).toBe('API')
    } finally {
      vi.stubGlobal('CSS', css)
    }
  })

  test('with lines too: found within those lines', () => {
    const text = view().state.doc.toString().split('\n')
    const listed = text.findIndex((l) => l === '- 乙') + 1
    find({ lines: `${listed}`, find: '- ' })
    expect(marked('cm-found')).toEqual([listed])
  })

  test('a .txt: its text alone, no markdown preview, found there', async () => {
    md.render.mockClear()
    contextChanged(ctxOf('notes'))
    await until('notes is in the editor', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString() === notes.text)
    link({ type: 'link', tab: 'main', path: '', query: { find: 'blue heron' }, file: 'notes' })
    expect(marked('cm-found')).toEqual([2])
    expect(words()).toBe('Blue Heron')
    expect(md.render).not.toHaveBeenCalled()
    expect(document.body.dataset.kind).toBe('json')
    contextChanged(ctxOf('plan'))
    await until('plan is in the editor again', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString() === file.text)
  })

  test('nowhere: said, and nothing marked', () => {
    find({ find: '没有这几个字' })
    expect(marked('cm-found')).toEqual([])
    expect(words()).toBe('')
    expect($('banner').textContent).toBe('Not found: “没有这几个字”')
    $('editor').dispatchEvent(new Event('pointerdown'))
    expect($('banner').hidden).toBe(true)
  })
})

describe("a pill's place is the file's it came for; a JSON file's cite stays a quote", () => {
  test('a place for a file still opening is not shown on the file opened next, even where its lines read the same', async () => {
    // A file slow to open (it never comes): the page is on it when its pill's place comes (#7232), then plan is opened.
    gugu.files.open.mockImplementationOnce(() => new Promise(() => {}))
    contextChanged(ctxOf('slow'))
    await until('the slow file is being opened', () => gugu.files.open.mock.calls.at(-1)?.[0].id === 'slow')
    // The slow file's place: its link names it (#7257 `file`).
    link({ type: 'link', tab: 'main', path: '', query: { lines: '1', h: fingerprint(file.text.split('\n')[0]!) }, file: 'slow' })
    contextChanged(ctxOf('plan'))
    await until('plan is in the editor again', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString() === file.text)
    expect(marked('cm-found')).toEqual([])
    expect(previewMarked('md-found')).toEqual([])
    expect($('banner').hidden).toBe(true)
    // The slow file's place was dropped when plan began opening (#7257): the slow file, opened later, is drawn with
    // nothing marked.
    contextChanged(ctxOf('slow'))
    await until('the slow file is in the editor', () => $('doc-title').textContent === 'slow.md' && document.querySelector('.cm-editor') !== null && view().state.doc.toString() === file.text)
    expect(marked('cm-found')).toEqual([])
    expect($('banner').hidden).toBe(true)
    // A place whose link names another file is not shown on this one, though its line 1 reads the same.
    link({ type: 'link', tab: 'main', path: '', query: { lines: '1', h: fingerprint(file.text.split('\n')[0]!) }, file: 'elsewhere' })
    expect(marked('cm-found')).toEqual([])
  })

  test('JSON: its view\'s lines are not the file\'s, so the words go alone — as they are', async () => {
    contextChanged(ctxOf('cfg'))
    await until('the JSON file is shown', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString().includes('不是标题'))
    select([line(2).from, line(3).to])
    expect(await menuOf()).toEqual({ x: 1, y: 1, items: [], file: config.entry, selection: { text: '  "a": "**粗**",\n  "b": "# 不是标题"', code: true } })
  })
})

test('closing a JSON tab asks its own editor, including after switching to another file', async () => {
  const tabId = 'group-app-slot:chat-1#config'
  const open = () => contextChanged({ ...ctxOf('cfg'), tabId })
  const edit = (value: string) => view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: value } })
  contextChanged(ctxOf('notes'))
  await until('notes opens', () => $('doc-title').textContent === 'notes.txt')
  open()
  await until('JSON opens', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString().includes('不是标题'))
  edit('{')
  expect(gugu.setTabDirty).toHaveBeenLastCalledWith(tabId, true)
  gugu.setTabDirty.mockClear()
  command('gugu.file.save:' + tabId)
  await until('invalid edits keep the tab open', () => gugu.setTabDirty.mock.calls.length > 0)
  expect(gugu.setTabDirty).toHaveBeenLastCalledWith(tabId, true)
  expect(view().state.doc.toString()).toBe('{')
  command('gugu.file.discard:' + tabId)
  expect(gugu.setTabDirty).toHaveBeenLastCalledWith(tabId, false)
  expect(view().state.doc.toString()).toContain('不是标题')
  edit('{"a":"revised","b":"kept"}')
  contextChanged(ctxOf('notes'))
  await until('the other file is active', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString() === notes.text)
  open()
  await until('the unapplied edit survives a switch', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString().includes('revised'))
  contextChanged(ctxOf('notes'))
  await until('the JSON editor is in the background', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString() === notes.text)
  command('gugu.file.save:' + tabId)
  await until('save clears the dirty mark', () => gugu.setTabDirty.mock.calls.at(-1)?.[1] === false)
  expect(config.data).toEqual({ a: 'revised', b: 'kept' })
  expect(config.transact).toHaveBeenCalledOnce()
  expect(view().state.doc.toString()).toBe(notes.text)
})

// A session's file: its reading's and its source's picks are the file's lines, as a chat file's.
describe("a session file's picks are told by their lines", () => {
  test('a paragraph picked in the reading, then a line in the source', async () => {
    contextChanged(ctxOf(sessionEntry.id))
    await until('the session file is open', () => $('doc-title').textContent === 'proof.md' && document.querySelector('#preview [data-line="3-4"]') !== null && document.querySelector('.cm-editor') !== null && view().state.doc.toString() === SESSION_TEXT)
    const paragraph = document.querySelector('#preview [data-line="3-4"]')!
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    const reading = await menuOf()
    expect(reading.file).toEqual(sessionEntry)
    expect(placesOf(reading)).toEqual([{ lines: '3-4', h: fingerprint('设 a 为偶数\n则 a² 为偶数') }])
    document.getSelection()!.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
    select([line(6).from, line(6).to])
    expect(placesOf(await menuOf())).toEqual([{ lines: '6', h: fingerprint('- 引理一') }])
  })

  test("a code file's picks are its lines too, its words quoted as code", async () => {
    contextChanged(ctxOf(codeEntry.id))
    await until('the code file is shown', () => $('doc-title').textContent === 'bound.py' && document.querySelector('.code-view') !== null && view().state.doc.toString() === CODE)
    select([line(3).from, line(4).to])
    const menu = await menuOf()
    expect(menu.file).toEqual(codeEntry)
    expect(menu.selection).toEqual({ text: CODE.split('\n').slice(2, 4).join('\n'), places: [{ at: { lines: '3-4', h: fingerprint(CODE.split('\n').slice(2, 4).join('\n')) } }], code: true })
  })
})


// The plain Markdown preview paints before the editor; hold its frame while the host notifies a whole-file read.
test('a watched whole file accepts external text before its editor mounts without making unsaved edits', async () => {
  const waitForMount: FrameRequestCallback[] = []
  const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => waitForMount.push(callback))
  const replacement = 'External changes already visible'
  const finalText = 'Another change'
  const read = (content: string) => ({ entry: sessionEntry, content, exact: true })
  gugu.files.draft.mockResolvedValueOnce(SESSION_TEXT)
  gugu.files.readText.mockResolvedValueOnce(read(SESSION_TEXT))
  gugu.setTabDirty.mockClear()
  try {
    contextChanged(ctxOf(sessionEntry.id))
    await until('the whole-file preview is ready but its editor has not been made', () =>
      $('preview-doc').textContent!.includes('设 a 为偶数') && waitForMount.length > 0)
    expect(document.querySelector('.cm-editor')).toBeNull()
    const notify = gugu.files.onChanged.mock.calls.find(([place]) =>
      (place as { id?: string }).id === sessionEntry.id)?.[1]
    expect(notify).toBeDefined()
    gugu.files.readText.mockResolvedValueOnce(read(replacement))
    notify!({ kind: 'resync' })
    await until('the preview updates without an attached editor', () => $('preview-doc').textContent!.includes(replacement))
    expect(document.querySelector('.cm-editor')).toBeNull()
    expect(gugu.setTabDirty).not.toHaveBeenCalledWith('fixture-file-tab', true)
    frames.mockRestore()
    waitForMount.splice(0).forEach(callback => requestAnimationFrame(callback))
    await until('the mounted editor starts with the latest disk text', () => document.querySelector('.cm-editor') !== null && view().state.doc.toString() === replacement)
    gugu.files.readText.mockResolvedValueOnce(read(finalText))
    notify!({ kind: 'resync' })
    await until('a later change also reaches the bound editor', () => view()?.state.doc.toString() === finalText)
    expect(document.body.classList.contains('json-dirty')).toBe(false)
    $('json-apply').click()
    expect(gugu.files.writeText).not.toHaveBeenCalled()
  } finally {
    frames.mockRestore()
    waitForMount.splice(0).forEach(callback => requestAnimationFrame(callback))
  }
})

test('a code file keeps a local edit and a disk edit made while its editor is parked', async () => {
  contextChanged(ctxOf(codeEntry.id))
  await until('the bound code is visible', () =>
    $('doc-title').textContent === 'bound.py' && document.querySelector('.code-view') !== null && view().state.doc.toString() === CODE)
  const oldName = 'is_bounded'
  view().dispatch({ changes: { from: CODE.indexOf(oldName), to: CODE.indexOf(oldName) + oldName.length, insert: 'check_bound' } })
  expect(document.body.classList.contains('json-dirty')).toBe(true)
  contextChanged(ctxOf('plan'))
  await until('the next document is visible', () => $('doc-title').textContent === 'plan.md' && document.querySelector('.cm-editor') !== null)

  const disk = CODE.replace('abs(limit) + 1', 'abs(limit) + 2')
  gugu.files.readText.mockClear()
  gugu.files.readText.mockResolvedValueOnce({ entry: codeEntry, content: disk, exact: true })
  const notify = gugu.files.onChanged.mock.calls.findLast(([place]) => (place as { id?: string }).id === codeEntry.id)?.[1]
  expect(notify).toBeDefined()
  notify!({ kind: 'resync' })
  await until('the parked file reads the disk update', () => gugu.files.readText.mock.settledResults[0]?.type === 'fulfilled')
  contextChanged(ctxOf(codeEntry.id))
  const merged = disk.replace(oldName, 'check_bound')
  await until('the returning editor shows both edits', () => document.querySelector('.code-view') !== null && view().state.doc.toString() === merged)
  expect(document.body.classList.contains('json-dirty')).toBe(true)
  $('json-apply').click()
  await until('the save writes both edits', () => gugu.files.writeText.mock.calls.at(-1)?.[1] === merged)
  expect(gugu.files.writeText).toHaveBeenLastCalledWith(codeEntry, merged)
  await until('the successful save marks the buffer clean', () => !document.body.classList.contains('json-dirty'))
})

// A chat file's Apply goes up to the server and can take seconds: the page says it is on its way, and a second press joins it.
test('Apply says it is applying until the write lands, and a second press writes nothing more', async () => {
  contextChanged(ctxOf(codeEntry.id))
  await until('the code file is shown, nothing unsaved', () =>
    $('doc-title').textContent === 'bound.py' && document.querySelector('.code-view') !== null && !document.body.classList.contains('json-dirty'))
  view().dispatch({ changes: { from: 0, insert: '# held\n' } })
  expect($('doc-sync').textContent).toBe('Not applied')
  let landed: () => void = () => undefined
  gugu.files.writeText.mockClear()
  gugu.files.writeText.mockImplementationOnce(() => new Promise<void>((resolve) => { landed = resolve }))
  $('json-apply').click()
  await until('the write is on its way', () => gugu.files.writeText.mock.calls.length === 1)
  expect($('doc-sync').textContent).toBe('Applying…')
  expect(($('json-apply') as HTMLButtonElement).disabled).toBe(true)
  expect(($('json-discard') as HTMLButtonElement).disabled).toBe(true)
  command('gugu.file.save:fixture-file-tab')
  await setImmediate()
  expect(gugu.files.writeText).toHaveBeenCalledOnce()
  landed()
  await until('the save lands and the buffer is clean', () => !document.body.classList.contains('json-dirty'))
  expect($('doc-sync').textContent).toBe('')
  expect(($('json-apply') as HTMLButtonElement).disabled).toBe(false)
  expect(gugu.files.writeText).toHaveBeenCalledOnce()
})

test('the same Files app shows a changed read-only, absolute file in a group folder without writing it', async () => {
  const groupWorkspace = 'folder:test-device//scratch/project'
  const outside = { ...sessionEntry, workspace: groupWorkspace, id: '/scratch/outside/notes.md', name: 'outside.md', readOnly: true }
  const initial = '# Original'
  const update = '# Changed elsewhere'
  const seed = ctxOf(sessionEntry.id)
  gugu.files.open.mockResolvedValueOnce({
    ...sessionFile, entry: outside, text: initial, exact: true, readOnly: true, readOnlyReason: 'stored-bytes',
  })
  contextChanged({
    ...seed,
    workspace: { ...sessionWorkspace, id: groupWorkspace, root: '/scratch/project' },
    file: { workspace: groupWorkspace, id: outside.id },
  })
  await until('the absolute read-only file is shown', () =>
    $('doc-title').textContent === 'outside.md' && document.querySelector('.cm-editor') !== null && view().state.doc.toString() === initial)
  expect(view().state.readOnly).toBe(true)
  gugu.files.readText.mockResolvedValueOnce({ entry: outside, content: update, exact: true })
  gugu.files.writeText.mockClear()
  const notify = gugu.files.onChanged.mock.calls.findLast(([place]) => (place as { id?: string }).id === outside.id)?.[1]
  expect(notify).toBeDefined()
  notify!({ kind: 'resync' })
  await until('the read-only file follows the new disk text', () => view().state.doc.toString() === update)
  expect(view().state.readOnly).toBe(true)
  expect(document.body.classList.contains('json-dirty')).toBe(false)
  $('json-apply').click()
  expect(gugu.files.writeText).not.toHaveBeenCalled()
})

// Only the app/main transport is an in-process stub. The held registration goes through the production watchFeed and
// native FilesRuntime after the gate opens. All reads/writes use a real temporary file; no test injects change or resync.
async function watchedCode(id: string, use: (fixture: Awaited<ReturnType<typeof openWatchedCode>>) => Promise<void>) {
  const fixture = await openWatchedCode(id)
  try {
    await use(fixture)
  } finally {
    await fixture.close()
  }
}

async function openWatchedCode(id: string) {
  const root = canonicalPath(await realpath(await mkdtemp(join(tmpdir(), 'gugu-watch-ready-'))))
  const path = join(root, id)
  const file = { ...codeEntry, id, name: id }
  const files = new FilesRuntime()
  acquire.mockResolvedValue({ value: { files }, release: async () => {} })
  const started = Promise.withResolvers<void>(), start = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>(), acknowledge = Promise.withResolvers<void>()
  const registered = Promise.withResolvers<void>(), stopped = Promise.withResolvers<void>()
  const heard: ExtensionFileChangeBatch[] = []
  const diskBatches: ExtensionFileChangeBatch[] = []
  // As when the file panel is already open, the OS watcher is shared. A real consumer proves the write has already
  // passed through the feed before the editor registers. This also rules out delayed native events as a false green.
  const stopPanel = await watchFeed(root, path, id, change => diskBatches.push(change))
  const readDisk = () => readFile(path, 'utf8')
  const read = vi.fn(readDisk)
  let deliver: Parameters<GuguHost['onFilesChanged']>[0]
  let stop: (() => void) | undefined
  const watch: GuguHost['appFiles']['watch'] = async ({ on, place, watchId }) => {
    if (!on) { stop?.(); stop = undefined; stopped.resolve(); return }
    if (place.id !== id) throw Error('unexpected file watch')
    started.resolve()
    await start.promise
    stop = await watchFeed(root, path, id, change => {
      heard.push(change)
      deliver(watchId, change)
    })
    ready.resolve()
    await acknowledge.promise
    registered.resolve()
  }
  const host = {
    appFiles: { watch },
    onFilesChanged(fn: typeof deliver) { deliver = fn; return () => {} },
    reportError: vi.fn(async () => {}),
  } as unknown as GuguHost & Record<string, unknown>
  const api = filesApi(host, host, vi.fn(), { keydown: vi.fn(), hold: () => () => {}, remember: vi.fn(), show: vi.fn(), showBar: vi.fn() })
  let unsubscribe: (() => void) | undefined
  const originalWatch = gugu.files.onChanged.getMockImplementation()!
  gugu.files.onChanged.mockImplementation((...args) => {
    if ((args[0] as { id?: string }).id !== id) return originalWatch(...args)
    unsubscribe = api.onChanged(...args)
    return unsubscribe
  })
  const originalRead = gugu.files.readText.getMockImplementation()!
  gugu.files.readText.mockImplementation(async ref => ref.id === id ? { entry: file, content: await read(), exact: true } : originalRead(ref))
  const open = () => contextChanged({ ...ctxOf(codeEntry.id), workspace: sessionWorkspace, file: { workspace: WS, id } })
  const write = (text: string) => writeFile(path, text)
  async function writeAndObserve(text: string) {
    const earlier = diskBatches.length
    await write(text)
    await until('the existing native feed consumed the disk write', () => diskBatches.length > earlier)
  }
  const close = async () => {
    gugu.files.onChanged.mockImplementation(originalWatch)
    gugu.files.readText.mockImplementation(originalRead)
    start.resolve()
    acknowledge.resolve()
    if (stop) { stop(); stop = undefined }
    stopPanel()
    await files.dispose()
    await rm(root, { recursive: true, force: true })
  }
  try {
    await writeAndObserve('initial = 1')
    open()
    return {
      open, read, readDisk, write, writeAndObserve, heard, started: started.promise, start, ready: ready.promise, acknowledge,
      unsubscribe: () => unsubscribe!(), stopped: stopped.promise, close,
      async acknowledgeRegistration() {
        acknowledge.resolve()
        await registered.promise
        await setImmediate() // let the real registration Promise deliver its outcome
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

const visibleText = () => document.querySelector('.cm-editor') && view().state.doc.toString()

test('rereads the disk after the native file watch is ready even when it has no change to replay', () => watchedCode('ready.py', async fixture => {
  await fixture.started
  await until('the first read is shown while native registration is held', () => visibleText() === 'initial = 1')
  await fixture.writeAndObserve('new = 2')
  expect(fixture.read).toHaveBeenCalledOnce()
  fixture.start.resolve()
  await fixture.ready
  expect(fixture.heard).toEqual([])
  await fixture.acknowledgeRegistration()
  expect(fixture.heard).toEqual([])
  expect(fixture.read).toHaveBeenCalledTimes(2)
  await until('the post-registration disk snapshot is shown without a file event', visibleText, text => text === 'new = 2')
  expect(document.body.classList.contains('json-dirty')).toBe(false)
}), 12_000)


test('unsubscribing before native registration finishes does not start a disk reread', () => watchedCode('unsubscribed-watch.py', async fixture => {
  await fixture.started
  await fixture.writeAndObserve('new = 2')
  fixture.unsubscribe()
  fixture.start.resolve()
  await fixture.ready
  await fixture.acknowledgeRegistration()
  await fixture.stopped
  expect(fixture.read).toHaveBeenCalledOnce()
  expect(fixture.heard).toEqual([])
}), 12_000)

test('rereads a parked file on the watch acknowledgement without changing the visible file', () => watchedCode('parked-watch.py', async fixture => {
  await fixture.started
  await until('the watched file has a view to park', () => visibleText() === 'initial = 1')
  await fixture.writeAndObserve('new = 2')
  contextChanged(ctxOf('plan'))
  await until('the other file is shown before the watch is ready', () => visibleText() === file.text)
  fixture.start.resolve()
  await fixture.ready
  await fixture.acknowledgeRegistration()
  await until('the parked file rereads on watch acknowledgement', () => fixture.read.mock.calls.length, count => count === 2)
  expect(fixture.heard).toEqual([])
  expect(visibleText()).toBe(file.text)
  fixture.open()
  await until('the returned file shows the new text', visibleText, text => text === 'new = 2')
  expect(fixture.read).toHaveBeenCalledTimes(2)
}), 12_000)

test('keeps the last disk version when a native change arrives during the ready catch-up read', () => watchedCode('overlapping-watch.py', async fixture => {
  await fixture.started
  await fixture.writeAndObserve('new = 2')
  fixture.start.resolve()
  await fixture.ready
  const captured = Promise.withResolvers<string>(), release = Promise.withResolvers<void>()
  fixture.read.mockImplementationOnce(async () => {
    const snapshot = await fixture.readDisk()
    captured.resolve(snapshot)
    await release.promise
    return snapshot
  })
  try {
    fixture.acknowledge.resolve()
    expect(await captured.promise).toBe('new = 2')
    await fixture.write('latest = 3')
    await until('the new write reached the editor through the native watch', () =>
      fixture.heard.some(batch => batch.kind === 'changes' && batch.changes.some(change => change.path === 'overlapping-watch.py')))
  } finally {
    release.resolve()
  }
  await until('the next read applies the newest disk text', visibleText, text => text === 'latest = 3')
  expect(fixture.read.mock.calls.length).toBeGreaterThanOrEqual(3)
  expect(document.body.classList.contains('json-dirty')).toBe(false)
}), 12_000)
