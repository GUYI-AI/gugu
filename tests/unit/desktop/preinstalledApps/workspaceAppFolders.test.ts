// @vitest-environment jsdom
// 群文件夹 App 的子文件夹(gugu-supabase 20261016012659):
// 文件夹在前,点进去、面包屑与「上一级」回来;「附件」是最上层的一个普通文件夹,排在文件夹最前;新建文件夹在当前文件夹里、建完就改名;
// 「移动到…」列出能去的文件夹(不含自己和自己里面的、现在的位置不可选);上传进当前文件夹,撞了名问「两个都留 / 替换原来的」;
// 「附件」还是能移进去的文件夹;删文件夹先说里面有几项。页面跑在假的 window.gugu 上 —— 判的是 App 怎么用宿主动词、怎么画。
// 父提交上没有文件夹:这里每一格都红。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { destroyCodeMirror } from '../../../support/destroyCodeMirror'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { importPageScript } from '../../../support/pageScript'
import { listedIn } from './folderList'
import { until } from '../../../support/awaitCondition'
import { fakeSharedMenu } from './sharedMenu'

// Every entry shares one fixed clock: creation order must not become a newer timestamp across a millisecond boundary.
const ago = (seconds: number) => new Date(Date.parse('2026-10-28T12:00:00Z') - seconds * 1000).toISOString()
type Entry = { id: string; name: string; displayName: string; type: string; contentType: string; parentId: string | null; path: string; systemRole: string | null; readOnly: boolean; createdBy: { id: string; name: string; kind: string }; createdAt: string; updatedAt: string; sourceMessageIds: string[]; canDelete: boolean }
const me = { id: 'u1', name: '张三', kind: 'human' }
const entry = (id: string, name: string, type: string, parentId: string | null, path: string, more: Partial<Entry> = {}): Entry => ({
  id, name, displayName: name, type, contentType: type === 'folder' ? 'inode/directory' : type === 'binary' ? 'image/png' : 'text/markdown',
  parentId, path, systemRole: null, readOnly: false, createdBy: me, createdAt: ago(600), updatedAt: ago(60), sourceMessageIds: [], canDelete: true, ...more,
})
const ENTRIES: Entry[] = []
const reset = () => {
  // The recent sort uses updatedAt. Seed one clock for the whole fixture: a
  // millisecond boundary between constructors must not reorder the next case.
  const times = { createdAt: ago(600), updatedAt: ago(60) }
  ENTRIES.splice(0, ENTRIES.length,
    // 「附件」 is shown by its role, whatever its row says (a stored name here that is not the shown one, so it tells).
    entry('att', 'attachments-store', 'folder', null, 'attachments-store', { systemRole: 'attachments', createdBy: { id: '', name: '', kind: 'system' } }),
    entry('contracts', '合同', 'folder', null, '合同'),
    entry('y2026', '2026', 'folder', 'contracts', '合同/2026'),
    entry('deal', '甲方.pdf', 'binary', 'y2026', '合同/2026/甲方.pdf'),
    // A change a little newer than shot.png's: the order between them is not left to the milliseconds the rig takes.
    entry('notes', 'notes.md', 'text', null, 'notes.md', { updatedAt: ago(50) }),
    entry('shot', 'shot.png', 'binary', 'att', 'attachments-store/shot.png'),
    // Where Apps keep their chat data: hidden like any name starting with a dot, until 「显示隐藏文件」.
    entry('appdata', '.appdata', 'folder', null, '.appdata'),
    entry('appdata-board', 'board', 'folder', 'appdata', '.appdata/board'))
  for (const item of ENTRIES) Object.assign(item, times)
}

const context = { chat: { id: 'chat-1', name: 'G', kind: 'group', groupId: 'chat-1' }, locale: 'zh-CN', capabilities: ['files:read', 'files:write'] }
const coded = (code: string, message: string) => Object.assign(new Error(message), { code })

// The phone's back key (gugu.navigation.onBack): held while in a folder, let go at the top.
const back = { handler: null as (() => void) | null, releases: 0 }
const menu = fakeSharedMenu()
const gugu = {
  // The host's own editor kit: the folder rules dialog is an editor of it.
  codemirror: vi.fn(async () => (await import('../../../../apps/desktop/src/session/app-runtime/codemirror-entry')).codemirror),
  showContextMenu: menu.showContextMenu,
  navigation: {
    go: vi.fn(async () => false),
    onBack: vi.fn(async (handler: () => void) => {
      back.handler = handler
      return async () => { back.handler = null; back.releases += 1 }
    }),
  },
  linkTo: vi.fn(async ({ file }: { file: { id: string } }) => `gugu-file://${file.id}`),
  setTabTitle: vi.fn(async () => {}),
  getContext: vi.fn(async () => context),
  onContextChanged: vi.fn((_callback: (next: unknown) => void) => () => {}),
  onCommand: vi.fn((_callback: (id: string) => void) => () => {}),
  openBrowserTab: vi.fn(async () => {}),
  onLink: vi.fn(() => () => {}),
  showMessage: vi.fn(async () => {}),
  files: {
    // Asked as a row's menu opens (a list carries no delete answer); the rig answers from its fixtures.
    canDelete: vi.fn(async (files: unknown) => [files].flat().map((file) => (file as { canDelete?: boolean }).canDelete === true)),
    viewPreferences: vi.fn(async (_place: unknown, options?: { showAppData?: boolean }) => ({ showAppData: options?.showAppData ?? false })),
    list: vi.fn(async (place?: { folder?: string }) => listedIn(ENTRIES, place)),
    onChanged: vi.fn(() => () => {}),
    open: vi.fn(async (e: Entry) => ({ entry: e, type: 'binary', blob: async () => new Blob([new Uint8Array([7])]), close: () => {} })),
    create: vi.fn(),
    remove: vi.fn(async (e: Entry) => void ENTRIES.splice(ENTRIES.findIndex((x) => x.id === e.id), 1)),
    rename: vi.fn(async (e: Entry, name: string) => ({ ...e, name })),
    replace: vi.fn(async (e: Entry) => ({ ...e, updatedAt: new Date().toISOString() })),
    mkdir: vi.fn(async ({ path }: { path: string }) => {
      const parts = path.split('/')
      const parent = ENTRIES.find((e) => e.type === 'folder' && e.path === parts.slice(0, -1).join('/'))
      const made = entry(`new-${ENTRIES.length}`, parts.at(-1)!, 'folder', parent?.id ?? null, path)
      ENTRIES.push(made)
      return made
    }),
    move: vi.fn(async (e: Entry, to: { folder: string }) => {
      if (to.folder === 'contracts' && e.name === 'notes.md' && ENTRIES.some((x) => x.parentId === 'contracts' && x.name === 'notes.md')) {
        throw coded('name-taken', 'workspace_name_taken: notes.md already exists in this folder')
      }
      const row = ENTRIES.find((x) => x.id === e.id)!
      row.parentId = to.folder || null
      return { ...row }
    }),
    openWith: vi.fn(async () => {}),
    // 「文件夹规则」: the chat folder's rules as the host answers them; a case sets what is read and how a save ends.
    rules: vi.fn(async (): Promise<Record<string, unknown>> => ({ chat: 'chat-1', rules: '', revision: 0, updatedAt: null, canEdit: true })),
    setRules: vi.fn(async (_place: unknown, rules: string, options: { revision?: number }): Promise<Record<string, unknown>> =>
      ({ chat: 'chat-1', rules, revision: (options.revision ?? 0) + 1, updatedAt: ago(0), canEdit: true })),
    upload: vi.fn(async (): Promise<Entry[]> => []),
    download: vi.fn(async () => true),
  },
}

const $ = (id: string) => document.getElementById(id) as HTMLElement
const names = () => [...$('file-list').querySelectorAll('.file .file-name')].map((n) => n.textContent)
const row = (id: string) => document.querySelector(`[data-id="${id}"]`) as HTMLElement
const open = (id: string) => (row(id).querySelector('.file-open') as HTMLButtonElement).click()
const more = (id: string) => ({ click: () => row(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
const crumbs = () => ($('crumbs').hidden ? null : [...$('crumbs').querySelectorAll('.crumb')].map((c) => c.textContent))
// What the page says, where a person can see it: with the App's own style.css applied (a style element while a test
// reads it), a line counts only when neither it nor anything it is in is hidden or not drawn — the list page does not draw
// the file's pane (F32), so a line in there says nothing to a person on the list.
const drawn = (el: Element | null) => {
  for (let at = el; at && at !== document.documentElement; at = at.parentElement) {
    if ((at as HTMLElement).hidden || getComputedStyle(at).display === 'none') return false
  }
  return el !== null
}
const said = () => [...document.querySelectorAll('.banner')].filter(drawn).map((b) => b.textContent)
const STYLE = readFileSync(resolve(process.cwd(), 'apps/desktop/preinstalled-apps/workspace/style.css'), 'utf8')
const styled = () => document.head.appendChild(Object.assign(document.createElement('style'), { textContent: STYLE }))
// What a case waits for (until has no deadline, and this project gives a case none — @@@no-case-budget): only the end of
// what was done — a call made, the list read again. Never an exact value: the value is held
// with expect once the step has ended, so a wrong one is red there and then; only a step that never ends waits.
/** 「+」 › 上传, to its end: the files are in the list (read again) and anything to ask is asked. */
const upload = async () => {
  $('new-doc').click()
  await menu.pick('上传')
  // Its end: 「上传」 is offered again once the files are in the list and anything to ask is asked.
  await vi.waitFor(async () => {
    $('new-doc').click()
    const done = menu.row('上传').enabled !== false
    await menu.dismiss()
    if (!done) throw new Error('the upload still under way')
  }, { timeout: 20_000 })
}
/** The App reads the list again (a read replaces all it held): through the upload's door, the refresh with an end to wait for. */
const refreshed = upload
/** After something done that reads the list again when it is over (a move, a rename): that read, drawn once it is back. */
const readAgain = (after: number) => until('the list read again', () => gugu.files.list.mock.calls.length > after)
/** What a step asked of the host (a folder read, the whole tree for a search or 「移动到…」), back and drawn: the rig answers at once. */
const settle = () => new Promise<void>((done) => setTimeout(done, 0))
/** Into a folder: it is read as it is entered (what was known of it is drawn meanwhile), so the case waits for that read. */
const enter = async (id: string) => {
  open(id)
  await settle()
}
/** A crumb, 上一级 and the top draw there and then: the top read once is not read again on the way back. */
const goTop = () => {
  if (!$('crumbs').hidden) ($('crumbs').querySelector('.crumb') as HTMLButtonElement).click()
  expect($('crumbs').hidden, 'back at the top').toBe(true)
}

const noticeResized: Array<() => void> = []
let leavePage = () => {}
afterAll(() => {
  leavePage()
  destroyCodeMirror(document)
})
beforeAll(async () => {
  reset()
  const html = readFileSync(resolve(process.cwd(), 'apps/desktop/preinstalled-apps/workspace/index.html'), 'utf8')
  const page = new DOMParser().parseFromString(html, 'text/html')
  document.body.innerHTML = page.body.innerHTML
  for (const attr of Array.from(page.body.attributes)) document.body.setAttribute(attr.name, attr.value)
  vi.stubGlobal('gugu', gugu)
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  // jsdom lays nothing out: the notice's size is what a case says it is, and it changes when the case says so.
  vi.stubGlobal('ResizeObserver', class { constructor(resized: () => void) { noticeResized.push(resized) } observe() {} disconnect() {} })
  // @ts-expect-error — 内置 App 是不经构建的纯 ES module,没有类型;运行时 import 可用。
  leavePage = await importPageScript(() => import('../../../../apps/desktop/preinstalled-apps/workspace/app.js'))
  await until('the list drawn', () => names().length > 0)
})

beforeEach(async () => {
  // Each case starts from the same list, shared with no case before it: nothing focused (a name field left open by a red
  // case holds the list — it is not drawn while a name is typed), no filter, and the list read again by the App itself
  // from the entries as they start — so what a red case left in it (an upload, a folder it made) is not there.
  (document.activeElement as HTMLElement | null)?.blur?.()
  await menu.dismiss()
  // The chat is put back as it starts, and says so as a chat says what changed (files.onChanged): every entry as it is
  // now, and the ones a case added gone — a folder read before is kept by its changes, never read again.
  const before = ENTRIES.map((e) => e.id)
  reset()
  const heard = (gugu.files.onChanged.mock.calls.at(-1) as unknown as [unknown, (change: unknown) => void] | undefined)?.[1]
  heard?.({ kind: 'entries', entries: ENTRIES.map((e) => ({ ...e })), gone: before.filter((id) => !ENTRIES.some((e) => e.id === id)) })
  gugu.files.upload.mockReset().mockImplementation(async () => [])
  ;($('filter') as HTMLInputElement).value = ''
  $('filter').dispatchEvent(new Event('input'))
  goTop()
  await refreshed()
  for (const banner of document.querySelectorAll<HTMLElement>('.banner')) banner.hidden = true
  $('conflicts').hidden = true
  $('rules-dialog').hidden = true
  // Each folder read once, as a person who opened them (the first case reads them; later ones find them kept).
  await enter('contracts')
  await enter('y2026')
  goTop()
  expect(names(), 'each case starts from the same list').toEqual(['附件', '合同', 'notes.md'])
})

describe('the folder on screen', () => {
  test.each(['refresh', 'event'])('equal timestamps keep name order after an unchanged %s', async (change) => {
    ENTRIES.find((e) => e.id === 'notes')!.updatedAt = ago(60)
    ENTRIES.push(entry('other', 'other.md', 'text', null, 'other.md'))
    await refreshed()
    expect(names()).toEqual(['附件', '合同', 'notes.md', 'other.md'])
    if (change === 'refresh') {
      ENTRIES.reverse()
      await refreshed()
    } else {
      const [, changed] = gugu.files.onChanged.mock.calls.at(-1) as unknown as [unknown, (change: unknown) => void]
      changed({ kind: 'entries', entries: [{ ...ENTRIES.find((e) => e.id === 'notes')! }], gone: [] })
    }
    expect(names()).toEqual(['附件', '合同', 'notes.md', 'other.md'])
  })

  test('same-name folders from different paths keep id order in search after refresh and events', async () => {
    ENTRIES.push(entry('z-folder', 'shared', 'folder', 'contracts', '合同/shared'))
    ENTRIES.push(entry('a-folder', 'shared', 'folder', 'y2026', '合同/2026/shared'))
    await refreshed()
    ;($('filter') as HTMLInputElement).value = 'shared'
    $('filter').dispatchEvent(new Event('input'))
    const ids = () => [...$('file-list').querySelectorAll<HTMLElement>('.file')].map((e) => e.dataset.id)
    await until('the database answered the search by name', () => gugu.files.list.mock.calls.some(([place]) => (place as { name?: string } | undefined)?.name === 'shared') && ids().length === 2)
    expect(ids()).toEqual(['a-folder', 'z-folder'])
    ENTRIES.reverse()
    await refreshed()
    expect(ids()).toEqual(['a-folder', 'z-folder'])
    const [, changed] = gugu.files.onChanged.mock.calls.at(-1) as unknown as [unknown, (change: unknown) => void]
    changed({ kind: 'entries', entries: [{ ...ENTRIES.find((e) => e.id === 'a-folder')! }], gone: [] })
    expect(ids()).toEqual(['a-folder', 'z-folder'])
  })

  test('the top: folders first, 「附件」 one of them; inside a folder only what is in it, and up goes back the way it came', async () => {
    expect(names()).toEqual(['附件', '合同', 'notes.md'])
    expect(row('shot'), 'what is in 「附件」 is not at the top').toBe(null)
    expect(row('contracts').querySelector('.file-meta')!.textContent).toContain('1 项')
    await enter('att')
    expect(names()).toEqual(['shot.png'])
    expect(crumbs()).toEqual(['聊天文件', '附件'])
    ;($('crumbs').querySelector('.back') as HTMLButtonElement).click()
    expect(names()).toEqual(['附件', '合同', 'notes.md'])
    await enter('contracts')
    expect(names()).toEqual(['2026'])
    expect(crumbs()).toEqual(['聊天文件', '合同'])
    await enter('y2026')
    expect(names()).toEqual(['甲方.pdf'])
    expect(crumbs()).toEqual(['聊天文件', '合同', '2026'])
    // Up goes one level; the crumb of the top goes to the top.
    ;($('crumbs').querySelector('.back') as HTMLButtonElement).click()
    expect(names()).toEqual(['2026'])
    goTop()
    expect(names()).toEqual(['附件', '合同', 'notes.md'])
  })

  test('a file the host asks to show (「在群文件夹中显示」): its folder entered, the file picked and scrolled to', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    const [changed] = gugu.onContextChanged.mock.calls.at(-1) as unknown as [(ctx: unknown) => unknown]
    const show = (revealRequest: string) => changed({ ...context, tabId: 'reveal', viewState: { root: 'chat', folder: 'y2026', reveal: 'deal', revealRequest } })
    await show('first')
    await until('the file picked', () => row('deal')?.classList.contains('picked') === true)
    expect(crumbs()).toEqual(['聊天文件', '合同', '2026'])
    expect([...document.querySelectorAll<HTMLElement>('.file.picked')].map((e) => e.dataset.id)).toEqual(['deal'])
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' })
    document.querySelector<HTMLButtonElement>('.pick-close')!.click()
    expect(row('deal').classList.contains('picked')).toBe(false)
    scrolled.mockClear()
    await show('first')
    expect(row('deal').classList.contains('picked')).toBe(false)
    expect(scrolled).not.toHaveBeenCalled()
    await show('again')
    await until('the same item selected again', () => row('deal')?.classList.contains('picked') === true)
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' })
    await changed({ ...context })
  })

  test('filtering searches every folder, each match saying the folder it is in', async () => {
    $('filter').setAttribute('value', '甲方')
    ;($('filter') as HTMLInputElement).value = '甲方'
    $('filter').dispatchEvent(new Event('input'))
    await settle() // the whole tree, read for the search: 甲方.pdf is two folders down
    expect(names()).toEqual(['甲方.pdf'])
    expect(row('deal').querySelector('.file-path')!.textContent).toBe('合同/2026')
    ;($('filter') as HTMLInputElement).value = ''
    $('filter').dispatchEvent(new Event('input'))
  })
})

test('U16: the phone group header command folds search, sort and writable creation into one menu', async () => {
  const update = gugu.onContextChanged.mock.calls[0]![0]
  const command = gugu.onCommand.mock.calls[0]![0]
  const viewState = { phoneGroupFolderMenu: true }
  try {
    command('gugu.workspace.phone-folder-menu')
    expect(menu.isOpen()).toBe(false)
    update({ ...context, viewState })
    await settle()
    expect(document.body.classList.contains('phone-group-folder-menu')).toBe(true)
    command('gugu.workspace.phone-folder-menu')
    expect(menu.labels()).toEqual(['搜索', '排序', '新建'])
    await menu.pick('排序', '名称')
    command('gugu.workspace.phone-folder-menu')
    expect(menu.row('排序', '名称').checked).toBe(true)
    expect(menu.labels('新建')).toContain('新建文件夹')
    await menu.pick('搜索')
    expect($('search').hidden).toBe(false)
    expect(document.activeElement?.id).toBe('filter')
    $('search-cancel').click()
    update({ ...context, viewState, capabilities: ['files:read'] })
    await settle()
    command('gugu.workspace.phone-folder-menu')
    expect(menu.labels()).toEqual(['搜索', '排序'])
  } finally {
    await menu.dismiss()
    update(context)
    await settle()
    // Restore the existing sibling cases' default newest-first ordering.
    $('sort').click()
    await menu.pick('最近')
  }
})

describe('the host\'s Back (the phone\'s back key)', () => {
  test('in a folder it is a folder up; at the top it is the host\'s again', async () => {
    const claims = gugu.navigation.onBack.mock.calls.length
    const releases = back.releases
    expect(back.handler, 'not held at the top').toBeNull()
    await enter('contracts')
    await enter('y2026')
    await until('the back step held', () => back.handler !== null)
    expect(gugu.navigation.onBack.mock.calls.length - claims, 'held once while in folders').toBe(1)
    back.handler!()
    expect(crumbs()).toEqual(['聊天文件', '合同'])
    back.handler!()
    expect(crumbs(), 'back at the top').toBeNull()
    await until('the back step let go', () => back.handler === null)
    expect(back.releases - releases).toBe(1)
  })

  test('with a row\'s menu open, Back is the host\'s menu\'s own; the page\'s Back stays a folder up', async () => {
    await enter('contracts')
    await until('the back step held', () => back.handler !== null)
    more('y2026').click()
    // The desktop's row menu is the host's shared menu: it takes Back first itself (its back layer), not through the page.
    expect(menu.isOpen(), 'the row menu is open').toBe(true)
    await menu.dismiss()
    expect(crumbs(), 'closing it stays in the folder').toEqual(['聊天文件', '合同'])
    back.handler!()
    expect(crumbs(), 'the next Back is a folder up').toBeNull()
    await until('let go at the top', () => back.handler === null)
  })

  test('a claim that fails is said, tried again on the next change, and held once it succeeds', async () => {
    gugu.navigation.onBack.mockImplementationOnce(async () => { throw coded('failed', 'no back here') })
    const claims = gugu.navigation.onBack.mock.calls.length
    await enter('contracts')
    await until('the failed claim said', () => said().some((line) => line?.includes('no back here')))
    await enter('y2026')
    await until('the claim tried again and held', () => back.handler !== null)
    expect(gugu.navigation.onBack.mock.calls.length - claims, 'the failed claim, then one that held').toBe(2)
    goTop()
    await until('let go at the top', () => back.handler === null)
  })
})

describe('what the chat says while the folder is open', () => {
  // A change heard is put in the list as it is: a file made, renamed, moved, deleted — no folder is read again for it.
  test('a file made, renamed, moved away and deleted elsewhere: the list follows, and nothing is listed again', async () => {
    const heard = (gugu.files.onChanged.mock.calls.at(-1) as unknown as [unknown, (change: unknown) => void])[1]
    const reads = gugu.files.list.mock.calls.length
    const made = entry('fresh', 'fresh.md', 'text', null, 'fresh.md', { updatedAt: ago(1) })
    heard({ kind: 'entries', entries: [made], gone: [] })
    expect(names(), 'made').toEqual(['附件', '合同', 'fresh.md', 'notes.md'])
    heard({ kind: 'entries', entries: [{ ...made, name: 'renamed.md', displayName: 'renamed.md', path: 'renamed.md' }], gone: [] })
    expect(names(), 'renamed').toEqual(['附件', '合同', 'renamed.md', 'notes.md'])
    heard({ kind: 'entries', entries: [{ ...ENTRIES.find((e) => e.id === 'notes')!, parentId: 'contracts', path: '合同/notes.md' }], gone: [] })
    expect(names(), 'moved into 合同').toEqual(['附件', '合同', 'renamed.md'])
    heard({ kind: 'entries', entries: [], gone: ['fresh'] })
    expect(names(), 'deleted').toEqual(['附件', '合同'])
    await enter('contracts')
    await settle()
    expect(names(), '合同 as its changes left it').toEqual(['2026', 'notes.md'])
    expect(gugu.files.list.mock.calls.length - reads, '合同 was read before: its changes keep it, nothing is read').toBe(0)
    // notes.md moves back where this rig's chat has it, as the chat would say it.
    heard({ kind: 'entries', entries: [{ ...ENTRIES.find((e) => e.id === 'notes')! }], gone: [] })
    expect(names(), 'moved out again').toEqual(['2026'])
  })
})

describe('hidden files', () => {
  test('a name starting with a dot is hidden until 「显示隐藏文件」 in the folder\'s own menu, and hidden again after', async () => {
    const blank = () => document.querySelector('aside.files')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    blank()
    await menu.pick('显示隐藏文件')
    await until('.appdata shown', () => names().includes('.appdata'))
    expect(gugu.files.viewPreferences).toHaveBeenLastCalledWith({ chat: 'chat-1' }, { showAppData: true })
    expect(names()).toEqual(['附件', '合同', '.appdata', 'notes.md'])
    blank()
    await menu.pick('不显示隐藏文件')
    await until('.appdata hidden', () => !names().includes('.appdata'))
    expect(names()).toEqual(['附件', '合同', 'notes.md'])
  })
})

describe('making, moving, uploading, deleting', () => {
  test.each([
    { typed: '思路', name: '思路.md', content: '' },
    { typed: 'outline.txt', name: 'outline.txt', content: '' },
    { typed: 'records.jsonl', name: 'records.jsonl', content: '' },
    { typed: 'config.json', name: 'config.json', content: {} },
    { typed: 'draft.v2.JSON', name: 'draft.v2.JSON', content: {} },
  ])('new document waits for $typed and creates only once after composition', async ({ typed, name, content }) => {
    await enter('contracts')
    const made = entry('new-doc-id', name, typeof content === 'string' ? 'text' : 'json', 'contracts', `合同/${name}`)
    gugu.files.create.mockReset().mockImplementation(async () => { ENTRIES.push(made); return made })
    gugu.files.openWith.mockClear()
    $('new-doc').click()
    await menu.pick('新建文档')
    await settle()
    expect(gugu.files.create).not.toHaveBeenCalled()
    const input = $('file-list').querySelector('input.rename-input') as HTMLInputElement
    expect(input.value).toBe('')
    input.value = typed
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    expect(gugu.files.create).not.toHaveBeenCalled()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settle()
    expect(gugu.files.create).toHaveBeenCalledExactlyOnceWith({ chat: 'chat-1', folder: 'contracts', name }, content)
    expect(gugu.files.openWith).toHaveBeenCalledExactlyOnceWith(made, expect.objectContaining({ intent: 'navigate' }))
  })

  test.each(['Escape', 'blur', 'empty'])('new document: %s leaves nothing behind', async (end) => {
    gugu.files.create.mockClear()
    $('new-doc').click()
    await menu.pick('新建文档')
    const input = $('file-list').querySelector<HTMLInputElement>('.rename-input')!
    input.value = end === 'empty' ? '   ' : 'cancel.md'
    if (end === 'blur') input.blur()
    else input.dispatchEvent(new KeyboardEvent('keydown', { key: end === 'empty' ? 'Enter' : end, bubbles: true }))
    await settle()
    expect(gugu.files.create).not.toHaveBeenCalled()
    expect(input.isConnected).toBe(false)
  })

  test('new document: invalid and taken names can be corrected without repeating the suffix', async () => {
    const final = entry('new-id', 'final.md', 'text', null, 'final.md')
    gugu.files.create.mockReset().mockRejectedValueOnce(coded('name-taken', 'taken')).mockImplementation(async () => { ENTRIES.push(final); return final })
    $('new-doc').click()
    await menu.pick('新建文档')
    const input = $('file-list').querySelector<HTMLInputElement>('.rename-input')!
    const submit = (name: string) => {
      input.value = name
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    }
    submit('bad/path')
    expect(gugu.files.create).not.toHaveBeenCalled()
    submit('taken.md')
    await settle()
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input)
    submit('final.md')
    submit('final.md')
    await settle()
    expect(gugu.files.create.mock.calls).toEqual([[{ chat: 'chat-1', name: 'taken.md' }, ''], [{ chat: 'chat-1', name: 'final.md' }, '']])
    expect(input.isConnected).toBe(false)
    expect($('list-banner').hidden).toBe(true)
  })

  test('double-clicking a file name edits it rather than opening the file', async () => {
    gugu.files.rename.mockClear()
    gugu.files.openWith.mockClear()
    const name = row('notes').querySelector('.file-name')!
    for (const detail of [1, 2]) name.dispatchEvent(new MouseEvent('click', { detail, bubbles: true }))
    name.dispatchEvent(new MouseEvent('dblclick', { detail: 2, bubbles: true }))
    const input = row('notes').querySelector('input.rename-input') as HTMLInputElement
    expect(input).not.toBeNull()
    input.value = 'changed'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settle()
    expect(gugu.files.rename).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'notes' }), 'changed.md')
    expect(gugu.files.openWith).not.toHaveBeenCalled()
  })

  test('新建文件夹 makes one in the folder on screen, with a name not taken there, and opens its name to edit', async () => {
    await enter('contracts')
    expect(names()).toEqual(['2026'])
    gugu.files.mkdir.mockClear()
    $('new-doc').click()
    await menu.pick('新建文件夹')
    await until('files.mkdir asked', () => gugu.files.mkdir.mock.calls.length > 0)
    expect(gugu.files.mkdir.mock.calls).toEqual([[{ chat: 'chat-1', path: '合同/新建文件夹' }]])
    await until('the name field', () => document.querySelector('.rename-input') !== null)
    expect((document.querySelector('.rename-input') as HTMLInputElement).value).toBe('新建文件夹')
    document.querySelector('.rename-input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  })

  test('「移动到…」 lists where it can go — not itself or what is in it; where it is now cannot be picked — and moves it there', async () => {
    more('contracts')!.click()
    // A folder's Rename, Move and Delete are its rare rows: under 更多 (menu-table.ts @@@menu-order).
    await menu.pick('更多', '移动到…')
    await settle() // every folder, read for where it can go
    expect($('move-dialog').hidden).toBe(false)
    expect($('move-title').textContent).toBe('把「合同」移到')
    const targets = [...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')]
    expect(targets.map((t) => t.textContent)).toEqual(['聊天文件（现在在这里）', '附件'])
    expect(targets[0]!.disabled).toBe(true)
    $('move-cancel').click()
    expect($('move-dialog').hidden).toBe(true)

    gugu.files.move.mockClear()
    more('notes')!.click()
    await menu.pick('更多', '移动到…')
    await settle()
    const into = [...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')].find((t) => t.textContent === '2026')!
    const listed = gugu.files.list.mock.calls.length
    into.click()
    await readAgain(listed)
    expect(gugu.files.move.mock.calls).toEqual([[expect.objectContaining({ id: 'notes' }), { folder: 'y2026' }]])
    expect(names()).toEqual(['附件', '合同'])
  })

  test('a move to a folder that has the name says so', async () => {
    ENTRIES.push(entry('dup', 'notes.md', 'text', 'contracts', '合同/notes.md'))
    await refreshed() // the list now has the second notes.md
    more('notes')!.click()
    await menu.pick('更多', '移动到…')
    await settle()
    const css = styled()
    try {
      const listed = gugu.files.list.mock.calls.length
      ;[...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')].find((t) => t.textContent === '合同')!.click()
      // Nothing moved: the banner says why, and the list is not read again (the row stays where it was).
      await until('the failure said', () => said().length > 0)
      expect(said()).toEqual(['这个文件夹里已经有「notes.md」了'])
      expect([gugu.files.list.mock.calls.length, row('notes').isConnected]).toEqual([listed, true])
    } finally {
      css.remove()
    }
  })

  test('a name taken on rename is said on the list, where the person is; the next thing done there takes it back', async () => {
    const css = styled()
    try {
      expect(said(), 'the instrument: nothing said yet').toEqual([])
      gugu.files.rename.mockRejectedValueOnce(coded('name-taken', '这个文件夹里已经有「合同」了'))
      more('notes')!.click()
      await menu.pick('更多', '改名')
      const input = document.querySelector('.rename-input') as HTMLInputElement
      input.value = '合同'
      const listed = gugu.files.list.mock.calls.length
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      await readAgain(listed)
      expect(said()).toEqual(['这个文件夹里已经有「合同」了'])
      // The control the instrument needs: the same line in the file's pane is not seen on the list page.
      $('banner').hidden = false
      $('banner').textContent = 'in the file pane'
      expect(said()).toEqual(['这个文件夹里已经有「合同」了'])
      $('banner').hidden = true
      await enter('contracts')
      expect(names()).toEqual(['2026'])
      expect(said()).toEqual([])
    } finally {
      css.remove()
    }
  })

  test('upload goes into the folder on screen; a name already there is asked about: keep both, or replace the old one', async () => {
    await enter('contracts')
    await enter('y2026')
    expect(names()).toEqual(['甲方.pdf'])
    // Picked as 甲方.pdf; the database named it 「甲方 (2).pdf」 (the upload says both).
    const copy = { ...entry('deal2', '甲方 (2).pdf', 'binary', 'y2026', '合同/2026/甲方 (2).pdf'), clashWith: 'deal' }
    gugu.files.upload.mockImplementationOnce(async () => {
      ENTRIES.push(copy)
      return [copy]
    })
    await upload()
    // The question is up by the upload's end (asked as the files come in, never later).
    expect($('conflicts').hidden).toBe(false)
    expect(gugu.files.upload.mock.calls.at(-1)).toEqual([{ chat: 'chat-1', folder: 'y2026' }])
    expect($('conflict-list').textContent).toContain('「甲方.pdf」已经有了，新传的这份叫「甲方 (2).pdf」。')
    const buttons = [...$('conflict-list').querySelectorAll('button')].map((b) => b.textContent)
    expect(buttons).toEqual(['两个都留', '替换原来的'])
    expect($('conflicts-done').hidden).toBe(true)
    $('conflicts-done').click()
    expect($('conflicts').hidden).toBe(false)
    ;[...$('conflict-list').querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '替换原来的')!.click()
    await until('deal2 removed', () => gugu.files.remove.mock.calls.some(([e]) => (e as { id?: string } | undefined)?.id === 'deal2'))
    // What it replaces is the old file as listed: its updatedAt, handed back as given (gugu-dev#1865).
    const deal = (gugu.files.replace.mock.calls.at(-1) as unknown[])[0] as { updatedAt: string }
    expect(gugu.files.replace).toHaveBeenCalledWith(expect.objectContaining({ id: 'deal' }), expect.any(Blob), { expectedUpdatedAt: deal.updatedAt })
    expect($('conflicts').hidden).toBe(true)
  })

  test('each unresolved upload keeps its choice; the remaining-copy action is explicit and disappears for one clash', async () => {
    await enter('contracts'); await enter('y2026')
    ENTRIES.push(entry('other', '乙方.pdf', 'binary', 'y2026', '合同/2026/乙方.pdf'))
    await refreshed()
    const copies = [
      { ...entry('deal2', '甲方 (2).pdf', 'binary', 'y2026', '合同/2026/甲方 (2).pdf'), clashWith: 'deal' },
      { ...entry('other2', '乙方 (2).pdf', 'binary', 'y2026', '合同/2026/乙方 (2).pdf'), clashWith: 'other' },
    ]
    gugu.files.upload.mockImplementationOnce(async () => { ENTRIES.push(...copies); return copies })
    await upload()
    expect($('conflict-list').children).toHaveLength(2)
    expect($('conflicts-done').hidden).toBe(false)
    expect($('conflicts-done').textContent).toBe('其余保留两份')
    const first = $('conflict-list').children[0]!
    ;[...first.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '两个都留')!.click()
    await until('one upload is still unanswered', () => $('conflict-list').children.length === 1)
    expect($('conflicts').hidden).toBe(false)
    expect($('conflicts-done').hidden).toBe(true)
    $('conflicts-done').click()
    expect($('conflicts').hidden).toBe(false)
    await until('the remaining actions are enabled', () => !$('conflict-list').querySelector<HTMLButtonElement>('button')!.disabled)
    ;[...$('conflict-list').querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '两个都留')!.click()
    await until('both explicit choices completed', () => $('conflicts').hidden === true)
    expect(ENTRIES.some(entry => entry.id === 'deal2')).toBe(true)
    expect(ENTRIES.some(entry => entry.id === 'other2')).toBe(true)
  })

  test('keeping all remaining copies requires the named bulk choice', async () => {
    await enter('contracts'); await enter('y2026')
    const copies = [
      { ...entry('deal2', '甲方 (2).pdf', 'binary', 'y2026', '合同/2026/甲方 (2).pdf'), clashWith: 'deal' },
      { ...entry('deal3', '甲方 (3).pdf', 'binary', 'y2026', '合同/2026/甲方 (3).pdf'), clashWith: 'deal' },
    ]
    gugu.files.upload.mockImplementationOnce(async () => { ENTRIES.push(...copies); return copies })
    await upload()
    expect($('conflicts').hidden).toBe(false)
    expect($('conflicts-done').textContent).toBe('其余保留两份')
    $('conflicts-done').click()
    expect($('conflicts').hidden).toBe(true)
    expect(copies.every(copy => ENTRIES.some(entry => entry.id === copy.id))).toBe(true)
  })

  test('a file picked as 「甲方 (2).pdf」 next to 甲方.pdf is just that: nothing is asked, nothing replaced', async () => {
    await enter('contracts')
    await enter('y2026')
    expect(names()).toEqual(['甲方.pdf'])
    const picked = { ...entry('deal2', '甲方 (2).pdf', 'binary', 'y2026', '合同/2026/甲方 (2).pdf'), clashWith: null }
    gugu.files.upload.mockImplementationOnce(async () => {
      ENTRIES.push(picked)
      return [picked]
    })
    gugu.files.replace.mockClear()
    await upload()
    // Both kept, side by side (same change time here: the order between them is not what this reads).
    expect([...names()].sort()).toEqual(['甲方 (2).pdf', '甲方.pdf'])
    expect($('conflicts').hidden).toBe(true)
    expect(gugu.files.replace).not.toHaveBeenCalled()
  })

  test('an empty subfolder says so of itself, not of the whole group folder', async () => {
    ENTRIES.push(entry('void', '空的', 'folder', null, '空的'))
    await refreshed() // the list now has the empty folder
    await enter('void')
    expect(crumbs()).toEqual(['聊天文件', '空的'])
    expect($('files-empty').hidden).toBe(false)
    expect($('files-empty-message').textContent).toBe('这个文件夹还是空的。')
  })

  test('a new folder\'s name field stays while a change is heard, and the folder is made where the list says it is now', async () => {
    await enter('contracts')
    expect(names()).toEqual(['2026'])
    await enter('y2026')
    expect(names()).toEqual(['甲方.pdf'])
    // Elsewhere, 合同 is renamed 协议: only its own entry is heard — what is in it still carries its old path.
    const heard = (gugu.files.onChanged.mock.calls.at(-1) as unknown as [unknown, (change: unknown) => void])[1]
    const renamedParent = { ...ENTRIES.find((e) => e.id === 'contracts')!, name: '协议', displayName: '协议', path: '协议' }
    // The folder as it is now (what the next list reads): 协议, and what is in it under 协议/.
    for (const e of ENTRIES) {
      if (e.id === 'contracts') Object.assign(e, { name: '协议', displayName: '协议', path: '协议' })
      else if (e.path.startsWith('合同/')) e.path = `协议/${e.path.slice(3)}`
    }
    heard({ kind: 'entries', entries: [renamedParent], gone: [] })
    gugu.files.mkdir.mockClear()
    $('new-doc').click()
    await menu.pick('新建文件夹')
    await until('files.mkdir asked', () => gugu.files.mkdir.mock.calls.length > 0)
    expect(gugu.files.mkdir.mock.calls).toEqual([[{ chat: 'chat-1', path: '协议/2026/新建文件夹' }]])
    await until('the name field', () => document.querySelector('.rename-input') !== null)
    const input = document.querySelector('.rename-input') as HTMLInputElement
    input.focus()
    // The folder's own change arrives while the name is being typed: the field is not drawn away.
    heard({ kind: 'entries', entries: [renamedParent], gone: [] })
    expect(document.querySelector('.rename-input')).toBe(input)
    // Dragging in the field selects text: the row is not draggable meanwhile.
    expect((input.closest('li') as HTMLElement).draggable).toBe(false)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await until('the name field gone', () => document.querySelector('.rename-input') === null)
  })

  test('deleting a folder asks once more, saying how much is in it', async () => {
    more('contracts')!.click()
    await until('delete offered', () => menu.isOpen() && menu.labels().includes('更多') && menu.labels('更多').includes('删除'))
    await menu.pick('更多', '删除')
    expect(menu.labels()).toEqual(['删除它和里面的 2 项'])
    await menu.pick('删除它和里面的 2 项')
    await until('contracts removed', () => gugu.files.remove.mock.calls.some(([e]) => (e as { id?: string } | undefined)?.id === 'contracts'))
  })

  test('a folder not opened yet: its delete does not guess a count — it says everything in it goes', async () => {
    ENTRIES.push(entry('far', '远', 'folder', null, '远'), entry('far-1', 'a.md', 'text', 'far', '远/a.md'))
    await refreshed() // the top names 远; what is in it is not read until it is opened
    expect(row('far').querySelector('.file-meta')!.textContent, 'no count before it is read').not.toContain('项')
    more('far')!.click()
    await settle() // whether it can be deleted, asked as the menu opens
    await menu.pick('更多', '删除')
    expect(menu.labels()).toEqual(['删除它和里面的全部内容'])
    await menu.dismiss()
    await enter('far')
    goTop()
    expect(row('far').querySelector('.file-meta')!.textContent, 'counted once read').toContain('1 项')
  })
})


describe('workspace file resource drag', () => {
  test('exports the host URL from a read-only file, after it is ready, without permitting a folder move', async () => {
    let finish!: (link: string) => void
    const filter = $('filter') as HTMLInputElement
    const capabilities = context.capabilities
    context.capabilities = ['files:read']
    try {
      // The whole tree, read for a search, first: the row drawn below is the one whose link is held.
      filter.value = 'note'
      filter.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
      gugu.linkTo.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve }))
      filter.value = 'notes'
      filter.dispatchEvent(new Event('input', { bubbles: true }))
      expect(row('notes').draggable).toBe(false)
      const link = 'gugu-file://123e4567-e89b-42d3-a456-426614174000'
      finish(link)
      await until('the resource link is ready to drag', () => row('notes').draggable)
      expect(gugu.linkTo).toHaveBeenLastCalledWith({ kind: 'file', file: expect.objectContaining({ id: 'notes' }) })
      const values = new Map<string, string>()
      const start = new Event('dragstart', { bubbles: true })
      Object.defineProperty(start, 'dataTransfer', { value: { setData: (type: string, value: string) => values.set(type, value) } })
      row('notes').dispatchEvent(start)
      expect(Object.fromEntries(values)).toEqual({ 'text/plain': link, 'text/uri-list': link })
      gugu.files.move.mockClear()
      $('file-list').dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
      expect(gugu.files.move).not.toHaveBeenCalled()
      row('notes').dispatchEvent(new Event('dragend', { bubbles: true }))
    } finally {
      context.capabilities = capabilities
      filter.value = ''
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
})

// 文件夹规则(gugu-supabase 20261205010000):「+」里的「文件夹规则…」打开对话框,读出来的是规则原文;能改的人整份保存(带读到的
// revision),不能改的人只读;存不进去的规则说第几行第几列,对话框留着;被规则拒的移动,横幅说规则作者写的那句话和第几行。
describe('文件夹规则', () => {
  const RULES = 'match "/合同/**" {\n  deny delete : "合同归档后不能删"\n}'
  // The dialog's editor, read and written as the text field it is to a person: its whole text, whether it can be
  // changed, where the caret is.
  const view = () => EditorView.findFromDOM($('rules-text').querySelector<HTMLElement>('.cm-editor')!)!
  const text = () => ({
    get value() { return view().state.doc.toString() },
    set value(to: string) { view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: to } }) },
    get readOnly() { return view().state.readOnly },
    get selectionStart() { return view().state.selection.main.from },
    get selectionEnd() { return view().state.selection.main.to },
    dispatchEvent: (event: Event) => view().contentDOM.dispatchEvent(event),
  })
  const typed = (words: string, userEvent = 'input.type') => view().dispatch({ ...view().state.replaceSelection(words), userEvent })
  const marked = () => [...$('rules-text').querySelectorAll('.cm-line')].map((line, at) => (line.classList.contains('cm-rule-refused') ? at + 1 : 0)).filter(Boolean)
  const openRules = async () => {
    $('new-doc').click()
    await menu.pick('文件夹规则…')
    await until('the rules read and shown', () => !$('rules-dialog').hidden)
  }

  test('whoever may change them reads the text and saves the whole of it at the revision read', async () => {
    gugu.files.rules.mockResolvedValueOnce({ chat: 'chat-1', rules: RULES, revision: 4, updatedAt: ago(30), canEdit: true })
    await openRules()
    expect(gugu.files.rules).toHaveBeenLastCalledWith({ chat: 'chat-1' })
    expect([$('rules-title').textContent, text().value, text().readOnly, $('rules-save').hidden, $('rules-cancel').textContent]).toEqual(['文件夹规则', RULES, false, false, '取消'])
    // What the dialog says about rules is drawn on the list page too (with the App's own stylesheet applied).
    const sheet = styled()
    try { expect([drawn($('rules-hint')), $('rules-hint').textContent]).toEqual([true, '规定这个文件夹里哪些事不能做。规则只拒绝、不放行，对所有人生效（包括群主和智能体）；已有的文件不受影响。']) } finally { sheet.remove() }
    text().value = `${RULES}\nmatch "/**" { deny create if size > 1000000 }`
    gugu.files.setRules.mockClear()
    $('rules-save').click()
    await until('saved and closed', () => $('rules-dialog').hidden === true)
    expect(gugu.files.setRules.mock.calls).toEqual([[{ chat: 'chat-1' }, `${RULES}\nmatch "/**" { deny create if size > 1000000 }`, { revision: 4 }]])
    const css = styled()
    try { expect(said()).toEqual(['文件夹规则已保存']) } finally { css.remove() }
  })

  // What just happened is said in a card over the bottom of the page: closed by the person, and gone by itself after a
  // while when it is not a failure. A failure stays until it is closed or the next thing is done.
  test('what just happened is a notice a person closes; one that is not a failure leaves by itself, a failure stays', async () => {
    const later = vi.spyOn(window, 'setTimeout')
    const leaves = () => later.mock.calls.filter(([, ms]) => ms === 5000)
    await openRules()
    $('rules-save').click()
    await until('saved and said', () => !$('list-banner').hidden)
    expect([$('list-banner').dataset.kind, $('list-banner').dataset.tone, $('list-banner').textContent]).toEqual(['notice', 'info', '文件夹规则已保存'])
    expect(leaves()).toHaveLength(1)
    ;(leaves()[0]![0] as () => void)()
    expect($('list-banner').hidden).toBe(true)

    later.mockClear()
    gugu.files.move.mockRejectedValueOnce(coded('unavailable', 'offline'))
    more('notes')!.click()
    await menu.pick('更多', '移动到…')
    await settle()
    ;[...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')].find((t) => t.textContent === '合同')!.click()
    await until('the failure said', () => !$('list-banner').hidden)
    expect([$('list-banner').dataset.kind, $('list-banner').dataset.tone, leaves()]).toEqual(['notice', 'error', []])
    const close = $('list-banner').querySelector<HTMLButtonElement>('.banner-close')!
    expect(close.getAttribute('aria-label')).toBe('关闭')
    close.click()
    expect($('list-banner').hidden).toBe(true)
    later.mockRestore()
  })

  test('a notice has the host\'s mark for its kind, and one that would leave waits while the pointer is on it', async () => {
    const later = vi.spyOn(window, 'setTimeout')
    const cleared = vi.spyOn(window, 'clearTimeout')
    const leaves = () => later.mock.results.filter((_, at) => later.mock.calls[at]![1] === 5000).map((made) => made.value as number)
    await openRules()
    $('rules-save').click()
    await until('saved and said', () => !$('list-banner').hidden)
    const mark = () => $('list-banner').querySelector('.banner-mark')!.getAttribute('name')
    expect(mark()).toBe('check-circle-2')
    const first = leaves()[0]!
    $('list-banner').dispatchEvent(new Event('pointerenter'))
    expect(cleared).toHaveBeenCalledWith(first)
    $('list-banner').dispatchEvent(new Event('pointerleave'))
    expect(leaves()).toHaveLength(2)

    gugu.files.move.mockRejectedValueOnce(coded('unavailable', 'offline'))
    more('notes')!.click()
    await menu.pick('更多', '移动到…')
    await settle()
    ;[...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')].find((t) => t.textContent === '合同')!.click()
    await until('the failure said', () => $('list-banner').dataset.tone === 'error')
    expect(mark()).toBe('alert-triangle')
    $('list-banner').querySelector<HTMLButtonElement>('.banner-close')!.click()
    later.mockRestore()
    cleared.mockRestore()
  })

  // A failure stays, over the bottom of the list: the list keeps the card's height (and its distance from the bottom)
  // free below its last row, so that row scrolls clear of the card, and the room follows the card when its words wrap.
  test('the list keeps as much room below its last row as the notice over it takes, as tall as the notice is now', async () => {
    let height = 40
    Object.defineProperty($('list-banner'), 'offsetHeight', { configurable: true, get: () => height })
    const room = () => $('file-list').style.getPropertyValue('--notice-room')
    try {
      gugu.files.move.mockRejectedValueOnce(coded('unavailable', 'offline'))
      more('notes')!.click()
      await menu.pick('更多', '移动到…')
      await settle()
      ;[...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')].find((t) => t.textContent === '合同')!.click()
      await until('the failure said', () => !$('list-banner').hidden)
      expect(room()).toBe('56px')
      height = 62 // its words wrapped to a second line
      for (const resized of noticeResized) resized()
      expect(room()).toBe('78px')
      $('list-banner').querySelector<HTMLButtonElement>('.banner-close')!.click()
      expect(room()).toBe('0px')
      const sheet = styled()
      try { expect(sheet.textContent).toContain('var(--notice-room, 0px)') } finally { sheet.remove() }
    } finally {
      delete ($('list-banner') as unknown as { offsetHeight?: number }).offsetHeight
    }
  })

  test('a member who may not change them reads only: no save, the one button closes, and who can is said', async () => {
    gugu.files.rules.mockResolvedValueOnce({ chat: 'chat-1', rules: RULES, revision: 4, updatedAt: ago(30), canEdit: false })
    await openRules()
    expect([text().value, text().readOnly, $('rules-save').hidden, $('rules-cancel').textContent]).toEqual([RULES, true, true, '关闭'])
    expect($('rules-hint').textContent).toContain('群主和管理员可以修改。')
    $('rules-cancel').click()
    expect($('rules-dialog').hidden).toBe(true)
  })

  test('rules that do not parse stay in the dialog with where the mistake is; rules changed by someone else are not overwritten', async () => {
    await openRules()
    const refused = (line: number, column: number, message: string) => gugu.files.setRules.mockRejectedValueOnce(Object.assign(
      new Error(`Folder rules, line ${line}, column ${column}: ${message}`), { code: 'invalid', detail: { reason: 'rules-syntax', line, column, message } }))
    // In Chinese, the database's sentence in plain words, and the caret where the mistake is.
    text().value = 'match "/a" {\n  allow create\n}'
    refused(2, 3, 'expected a statement: deny <operations> [if <condition> | unless <condition>] [: "message"]')
    $('rules-save').click()
    await until('the mistake said', () => !$('rules-error').hidden)
    expect([$('rules-dialog').hidden, $('rules-error').textContent, text().value]).toEqual([false, '第 2 行第 3 列：这里应该是 deny 开头的一行。上面的 match 是不是少了 }？', 'match "/a" {\n  allow create\n}'])
    expect([document.activeElement === view().contentDOM, text().selectionStart, text().selectionEnd]).toEqual([true, 15, 15])
    // A column is counted in characters: past one outside the BMP the caret is two units on.
    text().value = 'match "/😀" { deny create if kind == 7 }'
    refused(1, 31, '== compares two values of one kind, not a string and a int')
    $('rules-save').click()
    await until('the next mistake said', () => $('rules-error').textContent!.includes('=='))
    expect([$('rules-error').textContent, text().selectionStart]).toEqual(['第 1 行第 31 列：== 两边得是同一类的值，这里是文字和数字。', 31])
    // A sentence this App does not know is shown as the database said it.
    refused(1, 1, 'a sentence of a later database')
    $('rules-save').click()
    await until('said as it is', () => $('rules-error').textContent!.includes('later'))
    expect($('rules-error').textContent).toBe('第 1 行第 1 列：a sentence of a later database')
    gugu.files.setRules.mockRejectedValueOnce(coded('content-changed', 'The folder rules changed since revision 0 was read (now 1); read them again'))
    $('rules-save').click()
    await until('the conflict said', () => $('rules-error').textContent!.startsWith('别人'))
    expect([$('rules-dialog').hidden, $('rules-error').textContent]).toEqual([false, '别人刚改过这份规则，还没保存。关掉再打开可以看到最新的。'])
    text().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect($('rules-dialog').hidden).toBe(true)
  })

  // gugu-dev#2285: a refusal names its statement by line, so the rules opened from it show line numbers and mark that
  // line; opened from the menu nothing is marked; and when the rules were changed since, so that the line is no longer
  // that statement, nothing is marked and the dialog says the rules changed.
  describe('the statement that refused', () => {
    const refusal = (line: number, rule: string) => Object.assign(new Error('A folder rule of this chat does not allow …'),
      { code: 'denied', detail: { reason: 'folder-rule', op: 'create', path: '/合同/notes.md', match: '/合同/**', line, rule, message: '合同归档后不能删' } })
    const refusedThenRules = async (line: number, rule: string, now: string, canEdit = true) => {
      document.querySelector<HTMLButtonElement>('.banner .banner-close')?.click()
      gugu.files.move.mockRejectedValueOnce(refusal(line, rule))
      more('notes')!.click()
      await menu.pick('更多', '移动到…')
      await settle()
      ;[...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')].find((t) => t.textContent === '合同')!.click()
      await until('the refusal said', () => !!document.querySelector('.banner .banner-action'))
      gugu.files.rules.mockResolvedValueOnce({ chat: 'chat-1', rules: now, revision: 4, updatedAt: ago(30), canEdit })
      document.querySelector<HTMLButtonElement>('.banner .banner-action')!.click()
      await until('the rules opened from the refusal', () => !$('rules-dialog').hidden)
    }

    test('is marked, with line numbers, when the rules are opened from the refusal; not when they are opened from the menu', async () => {
      await refusedThenRules(2, 'deny delete : "合同归档后不能删"', RULES)
      expect(marked()).toEqual([2])
      // (The gutter's first element is its own hidden measure of the widest number, not a line's.)
      expect([...$('rules-text').querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')].filter((n) => n.style.visibility !== 'hidden').map((n) => n.textContent)).toEqual(['1', '2', '3'])
      expect($('rules-hint').textContent).not.toContain('改过')
      // The mark says which statement by its line: once the text changes it no longer can, and goes.
      typed('# 新的一行\n')
      expect(marked()).toEqual([])
      $('rules-cancel').click()
      gugu.files.rules.mockResolvedValueOnce({ chat: 'chat-1', rules: RULES, revision: 4, updatedAt: ago(30), canEdit: true })
      await openRules()
      expect([text().value, marked()]).toEqual([RULES, []])
    })

    test('is not marked when the rules were changed since: the dialog says they were', async () => {
      await refusedThenRules(2, 'deny delete : "合同归档后不能删"', `# 改过了\n${RULES}`)
      expect(marked()).toEqual([])
      expect($('rules-hint').textContent).toContain('规则在这之后改过，下面是现在的规则。')
      $('rules-cancel').click()
      // A line the rules no longer have is no line to mark either.
      await refusedThenRules(9, 'deny delete', RULES)
      expect(marked()).toEqual([])
      expect($('rules-hint').textContent).toContain('规则在这之后改过')
    })
  })

  // The editor is to a person the text field it replaced: what is typed, composed with an input method or pasted is
  // in the text that is saved, and what was typed is taken back by undo, back to what was read and no further.
  describe('the rules editor as a text field', () => {
    const paste = (words: string) => view().contentDOM.dispatchEvent(Object.assign(new Event('paste', { bubbles: true, cancelable: true }),
      { clipboardData: { getData: (type: string) => (type === 'text/plain' ? words : ''), types: ['text/plain'] } }))
    const opened = async (canEdit = true) => {
      gugu.files.rules.mockResolvedValueOnce({ chat: 'chat-1', rules: RULES, revision: 4, updatedAt: ago(30), canEdit })
      await openRules()
      view().dispatch({ selection: { anchor: view().state.doc.length } })
    }
    const saved = async () => {
      gugu.files.setRules.mockClear()
      $('rules-save').click()
      await until('saved and closed', () => $('rules-dialog').hidden === true)
      return gugu.files.setRules.mock.calls[0]![1]
    }

    test('what is typed is saved', async () => {
      await opened()
      typed('\nmatch "/**" { deny delete }')
      expect(await saved()).toBe(`${RULES}\nmatch "/**" { deny delete }`)
    })

    test('undo takes back what was typed, back to the rules as read and no further; rules opened again start a new history', async () => {
      await opened()
      typed('\n# one')
      typed('\n# two')
      expect(text().value).toBe(`${RULES}\n# one\n# two`)
      while (undo(view())) { /* until there is nothing to take back */ }
      expect(text().value).toBe(RULES)
      typed('\n# kept')
      $('rules-cancel').click()
      await opened()
      expect([text().value, undo(view())]).toEqual([RULES, false])
    })

    test('words composed with an input method are in the text and saved', async () => {
      await opened()
      // What the editor makes of a composition: one change marked as composed. (The keystrokes of a real input method
      // are the browser's; this is the editor's side of it.)
      typed('\n# 合同', 'input.type.compose')
      typed('归档', 'input.type.compose')
      expect(text().value).toBe(`${RULES}\n# 合同归档`)
      expect(await saved()).toBe(`${RULES}\n# 合同归档`)
    })

    test('pasted text goes in where the caret is, its lines kept, and is saved; a member who only reads pastes nothing', async () => {
      await opened()
      paste('\nmatch "/报价/**" {\n  deny delete\n}')
      expect(text().value).toBe(`${RULES}\nmatch "/报价/**" {\n  deny delete\n}`)
      expect(await saved()).toBe(`${RULES}\nmatch "/报价/**" {\n  deny delete\n}`)
      await opened(false)
      paste('\n# not mine to change')
      expect([text().value, text().readOnly]).toEqual([RULES, true])
      $('rules-cancel').click()
    })
  })

  test('a move a folder rule refuses says what the rule\'s author wrote, and which line', async () => {
    gugu.files.move.mockRejectedValueOnce(Object.assign(new Error('A folder rule of this chat does not allow putting /合同/notes.md there: 合同文件名写成 20261204-标题.pdf. The rule (line 2, in match "/合同/**"): deny create …'),
      { code: 'denied', detail: { reason: 'folder-rule', op: 'create', path: '/合同/notes.md', match: '/合同/**', line: 2, rule: 'deny delete : "合同归档后不能删"', message: '合同文件名写成 20261204-标题.pdf' } }))
    more('notes')!.click()
    await menu.pick('更多', '移动到…')
    await settle()
    const css = styled()
    try {
      const targets = [...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')]
      targets.find((t) => t.textContent === '合同')!.click()
      await until('the refusal said', () => said().length > 0)
      expect(said()).toEqual(['文件夹规则不允许：合同文件名写成 20261204-标题.pdf（规则第 2 行） 查看规则'])
      expect(row('notes').isConnected).toBe(true)
      // The refusal leads to the rules themselves; a failure that is not a rule's has no such way.
      gugu.files.rules.mockResolvedValueOnce({ chat: 'chat-1', rules: RULES, revision: 4, updatedAt: ago(30), canEdit: false })
      document.querySelector<HTMLButtonElement>('.banner .banner-action')!.click()
      await until('the rules opened from the refusal', () => !$('rules-dialog').hidden)
      expect([text().value, text().readOnly]).toEqual([RULES, true])
      // …with the statement that refused marked: line 2, as the refusal said.
      expect(marked()).toEqual([2])
      $('rules-cancel').click()
      gugu.files.move.mockRejectedValueOnce(coded('unavailable', 'offline'))
      more('notes')!.click()
      await menu.pick('更多', '移动到…')
      await settle()
      ;[...$('move-targets').querySelectorAll<HTMLButtonElement>('.move-target')].find((t) => t.textContent === '合同')!.click()
      await until('the other failure said', () => said().length > 0 && !said()[0]!.includes('规则'))
      expect(document.querySelector('.banner .banner-action')).toBeNull()
    } finally {
      css.remove()
    }
  })
})
