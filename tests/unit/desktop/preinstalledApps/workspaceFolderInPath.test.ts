// @vitest-environment jsdom
// A folder pressed in a file's path: the Files page lists it in that tab, and again when the app is started anew. The page,
// the host's `openFolderInTab` and what the tab keeps (JSON) are the real ones; the rest of the host is answered here.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { importPageScript } from '../../../support/pageScript'
import { until } from '../../../support/awaitCondition'
import { openFolderInTab } from '../../../../apps/desktop/src/session/renderer/features/sessions/file-view/file-view-kinds'

const WS = 'session:task-1'
const ROOT = '/Users/me/proj'
const wc = (path: string, type: 'folder' | 'text') => {
  const name = path.split('/').pop()!
  return { id: path, name, displayName: name, type, contentType: type === 'folder' ? 'inode/directory' : 'text/plain', parentId: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null,
    path, absolutePath: `${ROOT}/${path}`, workspace: WS, systemRole: null, readOnly: false, createdBy: null, createdAt: '2026-10-31T12:00:00Z', updatedAt: '2026-10-31T12:00:00Z', sourceMessageIds: [], canDelete: true, size: type === 'folder' ? null : 3 }
}
const TREE: Record<string, ReturnType<typeof wc>[]> = { '': [wc('src', 'folder'), wc('notes.py', 'text')], src: [wc('src/main.py', 'text')] }
const context = {
  tabId: 'tab-1', chat: { id: 'dm-1', name: 'Kip', kind: 'dm', groupId: null, members: [] }, workspace: { id: WS, sessionId: 'task-1', agentId: 'user:kip', root: ROOT },
  locale: 'zh-CN', capabilities: ['files:read', 'files:write'],
}

/** What the tab keeps: the page is told it at every start, as JSON. */
let kept: string | undefined
let contextChanged: (ctx: unknown) => void
const tell = (file?: { workspace: string; id: string }) => ({ ...context, ...(file ? { file } : {}), ...(kept ? { viewState: JSON.parse(kept) as unknown } : {}) })
const layout = { open: (_kind: string, _args: unknown, config: { viewState: Record<string, unknown> }) => { kept = JSON.stringify(config.viewState); contextChanged(tell()); return 'tab-1' } }
let handed: { workspace: string; id: string } | undefined
const gugu = {
  setTabTitle: vi.fn(async () => {}), setTabDirty: vi.fn(async () => {}), reportError: vi.fn(async () => {}),
  getContext: vi.fn(async () => tell(handed)),
  onContextChanged: vi.fn((fn: (ctx: unknown) => void) => { contextChanged = fn; return () => {} }),
  onLink: vi.fn(() => () => {}),
  codemirror: vi.fn(async () => (await import('../../../../apps/desktop/src/session/app-runtime/codemirror-entry')).codemirror),
  files: {
    viewPreferences: vi.fn(async () => ({ showAppData: false })),
    list: vi.fn(async (place: { workspace?: string; folder?: string }) => (place.workspace ? TREE[place.folder ?? ''] ?? [] : []).map((entry) => ({ ...entry }))),
    onChanged: vi.fn(() => () => {}),
    readText: vi.fn(async (ref: { id: string }) => ({ entry: wc(ref.id, 'text'), content: 'a\n' })),
    draft: vi.fn(async () => null),
    draftWithBase: vi.fn(async () => null),
    canDelete: vi.fn(async () => [false]),
    openWith: vi.fn(async (ref: { folder: string }) => openFolderInTab(layout, 'tab-1', ref.folder)),
  },
}

const $ = (id: string) => document.getElementById(id) as HTMLElement
const names = () => [...$('file-list').querySelectorAll('.file .file-name')].map((name) => name.textContent)
let leavePage = () => {}
/** The app started: a new page, told what the tab keeps. */
async function start(file?: { workspace: string; id: string }) {
  leavePage()
  handed = file
  const html = readFileSync(resolve(process.cwd(), 'apps/desktop/preinstalled-apps/workspace/index.html'), 'utf8')
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
  document.body.className = ''
  gugu.files.list.mockClear()
  vi.resetModules()
  // @ts-expect-error — 内置 App 是不经构建的纯 ES module,没有类型;运行时 import 可用。
  leavePage = await importPageScript(() => import('../../../../apps/desktop/preinstalled-apps/workspace/app.js'))
}
const listed = () => until('the folder read and drawn', () => gugu.files.list.mock.calls.length > 0 && $('files-empty-progress').hidden && (names().length > 0 || !$('files-empty').hidden))

beforeAll(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('gugu', gugu)
  vi.stubGlobal('CSS', { escape: (text: string) => text })
})
afterEach(() => { kept = undefined })
afterAll(async () => {
  leavePage()
  // The page's last frame still calls the host.
  await new Promise((drawn) => requestAnimationFrame(drawn))
  vi.unstubAllGlobals()
})

test.each([
  ['the working folder itself', 'proj', null, ['src', 'notes.py']],
  ['a folder in it', 'src', 'src', ['main.py']],
])('%s pressed in a file\'s path: its files, there and after a restart', async (_which, folder, keeps, files) => {
  await start({ workspace: WS, id: 'src/main.py' })
  const segment = () => [...$('doc-path').querySelectorAll('button')].find((button) => button.textContent === folder)
  await until('the path drawn', () => !!segment())
  segment()!.click()
  await until('the list instead of the file', () => !document.body.classList.contains('show-doc'))
  await listed()
  expect(names()).toEqual(files)
  expect(JSON.parse(kept!)).toEqual({ root: 'workspace', folder: keeps })
  await start()
  await listed()
  expect(names()).toEqual(files)
})

test('a tab kept from before, its top named by an empty string: its files', async () => {
  kept = JSON.stringify({ root: 'workspace', folder: '' })
  await start()
  await listed()
  expect(names()).toEqual(['src', 'notes.py'])
})
