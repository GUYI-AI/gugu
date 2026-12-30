// @vitest-environment jsdom
// 群文件夹第三步(owner 10-28):多选 —— 勾选框、Ctrl/⌘、Shift 连续选、长按(手机);选中以后一次下载(API 20:桌面问
// 一次文件夹、手机走系统分享)、一起设为临时或持续保存(只交自己传的、有云端副本的,其余说明跳过了几个)、在聊天中
// 一条一条定位(1/3 ‹ ›)。换文件夹、换类型都放开选中。页面跑在假的 window.gugu 上。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { importPageScript } from '../../../support/pageScript'
import { listedIn } from './folderList'
import { until } from '../../../support/awaitCondition'
import { fakeSharedMenu } from './sharedMenu'

const now = Date.parse('2026-10-28T12:00:00Z')
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()
const zhang = { id: 'u1', name: '张三', kind: 'human' }
const b = { id: 'u2', name: 'B 号', kind: 'human' }
const file = (id: string, name: string, contentType: string, at: string, more: Record<string, unknown> = {}) => ({
  id, name, displayName: name, suffix: name.slice(name.lastIndexOf('.')), contentType, type: 'binary', size: 1000, parentId: null, path: name,
  systemRole: null, readOnly: false, createdAt: at, updatedAt: at, createdBy: zhang, sourceMessageIds: [], canDelete: true, ...more,
})
const ENTRIES = [
  file('a', 'a.pdf', 'application/pdf', ago(100), { keep: { expiresAt: null, mine: true }, sourceMessageIds: ['m-a'] }),
  file('b', 'b.pdf', 'application/pdf', ago(200), { createdBy: b, keep: { expiresAt: null, mine: false }, sourceMessageIds: ['m-b'] }),
  file('c', 'c.zip', 'application/zip', ago(300), { keep: { expiresAt: null, mine: true } }),
  file('d', 'd.md', 'text/markdown', ago(400), { type: 'text', keep: null, sourceMessageIds: ['m-d'] }),
]

let touch = false
const context = { chat: { id: 'chat-1', name: 'G', kind: 'group', groupId: 'chat-1' }, locale: 'zh-CN', capabilities: ['files:read', 'files:write'] }
const menu = fakeSharedMenu()
const gugu = {
  showContextMenu: menu.showContextMenu,
  linkTo: vi.fn(async ({ file }: { file: { id: string } }) => `gugu-file://${file.id}`),
  setTabTitle: vi.fn(async () => {}),
  getContext: vi.fn(async () => context),
  onContextChanged: vi.fn(() => () => {}),
  onLink: vi.fn(() => () => {}),
  showMessage: vi.fn(async () => {}),
  clipboard: { writeText: vi.fn(async () => {}) },
  files: {
    // Asked as a row's menu opens (a list carries no delete answer); the rig answers from its fixtures.
    canDelete: vi.fn(async (files: unknown) => [files].flat().map((file) => (file as { canDelete?: boolean }).canDelete === true)),
    viewPreferences: vi.fn(async () => ({ showAppData: false })),
    list: vi.fn(async (place?: { folder?: string }) => listedIn(ENTRIES, place)),
    rename: vi.fn(),
    onChanged: vi.fn(() => () => {}),
    openWith: vi.fn(async () => {}),
    download: vi.fn(async (files: unknown[]) => (Array.isArray(files) ? files.length : true)),
    keep: vi.fn(async (files: unknown[]) => ({ changed: files.length })),
    forward: vi.fn(async () => {}) as ReturnType<typeof vi.fn> | undefined,
  },
}

const $ = (id: string) => document.getElementById(id) as HTMLElement
const ids = () => [...$('file-list').querySelectorAll<HTMLElement>('li.file')].map((li) => li.dataset.id)
const row = (id: string) => document.querySelector(`[data-id="${id}"]`) as HTMLElement
const open = (id: string, init: MouseEventInit = {}) => row(id).querySelector('.file-open')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
const select = async (id: string) => {
  if (!bar().hidden) return open(id)
  row(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await menu.pick('更多', '选择')
}
const picked = () => ids().filter((id) => row(id!).classList.contains('picked'))
const bar = () => $('pick-bar')
const barButton = (text: string) => [...bar().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!
const more = () => bar().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
const pickMore = async (label: string) => {
  more().click()
  await menu.pick(label)
}
const banner = () => [$('banner'), $('list-banner')].filter((node) => !node.hidden).map((node) => node.textContent).join('')
const pressEscape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

let leavePage = () => {}
afterAll(() => leavePage())
beforeAll(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  localStorage.clear()
  const html = readFileSync(resolve(process.cwd(), 'apps/desktop/preinstalled-apps/workspace/index.html'), 'utf8')
  const page = new DOMParser().parseFromString(html, 'text/html')
  document.body.innerHTML = page.body.innerHTML
  for (const attr of Array.from(page.body.attributes)) document.body.setAttribute(attr.name, attr.value)
  vi.stubGlobal('gugu', gugu)
  vi.stubGlobal('matchMedia', (query: string) => ({ get matches() { return touch && query.includes('pointer: coarse') } }))
  // @ts-expect-error — 内置 App 是不经构建的纯 ES module,没有类型;运行时 import 可用。
  leavePage = await importPageScript(() => import('../../../../apps/desktop/preinstalled-apps/workspace/app.js'))
  await until('the list drawn', () => ids().length === 4)
})

afterAll(() => vi.restoreAllMocks())

beforeEach(async () => {
  pressEscape()
  pressEscape()
  await menu.dismiss()
  touch = false
  gugu.files.openWith.mockClear()
})

describe('picking', () => {
  test('Escape cancels F2 rename before it clears the underlying selection', async () => {
    await select('a')
    const file = row('a').querySelector<HTMLButtonElement>('.file-open')!
    file.focus()
    expect(document.activeElement).toBe(file)
    file.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }))
    const edit = row('a').querySelector<HTMLInputElement>('.rename-input')!
    expect(document.activeElement).toBe(edit)
    edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await until('rename closed', () => !document.querySelector('.rename-input'))
    expect(picked()).toEqual(['a'])
    pressEscape()
    expect(picked()).toEqual([])
  })

  test.each([{ isComposing: true }, { keyCode: 229 }])('F2 keeps candidate Enter and Escape inside the name (%o)', async init => {
    await select('a')
    row('a').querySelector('.file-open')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
    const edit = row('a').querySelector<HTMLInputElement>('.rename-input')!
    edit.value = 'new.pdf'
    for (const key of ['Enter', 'Escape']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      edit.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(edit)
      expect(picked()).toEqual(['a'])
      expect(gugu.files.rename).not.toHaveBeenCalled()
    }
    edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await until('rename cancelled', () => !edit.isConnected)
    expect(gugu.files.rename).not.toHaveBeenCalled()
    expect(picked()).toEqual(['a'])
    pressEscape()
    expect(picked()).toEqual([])
  })

  test('Select highlights the row; a later press toggles, and Escape lets go of all', async () => {
    expect(bar().hidden).toBe(true)
    await select('a')
    expect(picked()).toEqual(['a'])
    expect(bar().querySelector('.pick-count')!.textContent).toBe('已选 1 项')
    expect(row('a').getAttribute('aria-selected')).toBe('true')
    open('c')
    expect(picked()).toEqual(['a', 'c'])
    expect(gugu.files.openWith).not.toHaveBeenCalled()
    open('a')
    expect(picked()).toEqual(['c'])
    pressEscape()
    expect(picked()).toEqual([])
    expect(bar().hidden).toBe(true)
  })

  test('Select picks without opening; Shift picks the run from the one pressed last, in the order on screen', async () => {
    await select('a')
    expect(picked()).toEqual(['a'])
    open('d', { shiftKey: true })
    expect(picked()).toEqual(['a', 'b', 'c', 'd'])
    pressEscape()
    await select('b')
    await select('b')
    expect(picked()).toEqual([])
    expect(gugu.files.openWith).not.toHaveBeenCalled()
  })

  test('a touch click without pointerup opens the file without a late row menu', async () => {
    touch = true
    const before = menu.showContextMenu.mock.calls.length
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const target = row('b').querySelector('.file-open')!
      target.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'touch', pointerId: 7 }))
      await vi.advanceTimersByTimeAsync(120)
      target.dispatchEvent(Object.assign(new MouseEvent('click', { bubbles: true, detail: 1 }), { pointerType: 'mouse', pointerId: 7 }))
      await vi.advanceTimersByTimeAsync(600)
      expect(gugu.files.openWith).toHaveBeenCalledTimes(1)
      expect(menu.showContextMenu.mock.calls).toHaveLength(before)
    } finally { vi.useRealTimers(); await menu.dismiss() }
  })

  test('a long press opens the file menu; choosing Select enters selection without opening', async () => {
    touch = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const target = row('b').querySelector('.file-open')!
      target.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'touch' }))
      await vi.advanceTimersByTimeAsync(500)
      target.dispatchEvent(Object.assign(new MouseEvent('pointerup', { bubbles: true }), { pointerType: 'touch' }))
      open('b')
      expect(picked()).toEqual([])
      // A phone's file menu is the host's shared menu too (one menu, one submenu style, one Delete confirm).
      expect(menu.isOpen()).toBe(true)
      vi.useRealTimers()
      await menu.pick('更多', '选择')
      expect(picked()).toEqual(['b'])
      expect($('select-files').getAttribute('aria-pressed')).toBe('true')
      expect(gugu.files.openWith).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); await menu.dismiss() }

  })

  test('single click still opens; the desktop has no per-row overflow button', async () => {
    open('a')
    expect(gugu.files.openWith).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a' }), expect.objectContaining({ intent: 'navigate' }))
    expect(picked()).toEqual([])
    expect(document.querySelector('.row-more')).toBe(null)
  })

  test.each([450, 550])('a native touch contextmenu at %ims opens once, before or after the hold timer', async (nativeAt) => {
    touch = true
    const before = menu.showContextMenu.mock.calls.length
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const target = row('b').querySelector('.file-open')!
      target.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'touch' }))
      await vi.advanceTimersByTimeAsync(nativeAt)
      const opened = () => menu.showContextMenu.mock.calls.length - before
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      expect(opened()).toBe(1)
      await vi.advanceTimersByTimeAsync(500)
      expect(opened()).toBe(1)
      target.dispatchEvent(Object.assign(new MouseEvent('pointerup', { bubbles: true }), { pointerType: 'touch' }))
      open('b')
      expect(menu.isOpen()).toBe(true)
      expect(opened()).toBe(1)
      expect(picked()).toEqual([])
      expect(gugu.files.openWith).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); await menu.dismiss() }
  })

  test('deselecting the last desktop menu selection restores single-click opening', async () => {
    row('b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await menu.pick('更多', '选择')
    expect(picked()).toEqual(['b'])
    open('b')
    expect(picked()).toEqual([])
    expect($('select-files').getAttribute('aria-pressed')).toBe('false')
    open('a')
    expect(gugu.files.openWith).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a' }), expect.objectContaining({ intent: 'navigate' }))
  })

  test('only the list header offers select all, reports a partial selection, and clears all', async () => {
    expect(document.querySelector('.files-toolbar [role="checkbox"]')).toBeNull()
    const all = $('file-list').querySelector<HTMLButtonElement>('[aria-label="全选"]')!
    all.click()
    expect(picked()).toEqual(['a', 'b', 'c', 'd'])
    expect(all.getAttribute('aria-checked')).toBe('true')
    open('b')
    expect(all.getAttribute('aria-checked')).toBe('mixed')
    all.click()
    all.click()
    expect(picked()).toEqual([])
    expect(all.getAttribute('aria-checked')).toBe('false')
    expect(bar().parentElement).toBe(document.querySelector('aside.files'))
  })

  test('mobile Select works before anything is picked and the separate checkbox never opens a file', async () => {
    touch = true
    $('select-files').click()
    expect($('select-files').getAttribute('aria-pressed')).toBe('true')
    const checkbox = row('c').querySelector<HTMLButtonElement>('[role="checkbox"]')!
    expect(checkbox.nextElementSibling?.className).toBe('file-open')
    checkbox.click()
    expect(picked()).toEqual(['c'])
    expect(gugu.files.openWith).not.toHaveBeenCalled()
    checkbox.click()
    expect(picked()).toEqual([])
    expect($('select-files').getAttribute('aria-pressed')).toBe('true')
    $('select-files').click()
    expect(picked()).toEqual([])
    expect($('select-files').getAttribute('aria-pressed')).toBe('false')
  })

  test('the desktop bar and its More menu split the same actions as a right-click', async () => {
    await select('a')
    open('c')
    const labels = [...bar().querySelectorAll('button')].map((button) => button.textContent || button.getAttribute('aria-label'))
    expect(labels).toEqual(['转发', '下载', '更多', '取消选择'])
    more().click()
    expect(more().getAttribute('aria-expanded')).toBe('true')
    const extra = menu.labels()
    expect(extra).toEqual(['设为临时', '设为持续保存', '在聊天中定位'])
    await menu.dismiss()
    expect(more().getAttribute('aria-expanded')).toBe('false')
    expect(picked()).toEqual(['a', 'c'])
    row('a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    expect(menu.labels()).toEqual([...labels.slice(0, 2), ...extra, '取消选择'])
    await menu.dismiss()
    bar().querySelector<HTMLButtonElement>('.pick-close')!.click()
    expect(picked()).toEqual([])
  })

  test('More leaves out both retention commands without write access', async () => {
    const capabilities = context.capabilities
    context.capabilities = ['files:read']
    try {
      await select('a')
      more().click()
      expect(menu.labels()).toEqual(['在聊天中定位'])
      await menu.dismiss()
    } finally {
      context.capabilities = capabilities
    }
  })

  test('the phone keeps the actions on its bottom bar and the chat navigation replaces Show in chat', async () => {
    touch = true
    await select('a')
    expect(more()).toBeNull()
    expect(barButton('设为临时')).toBeDefined()
    expect(barButton('设为持续保存')).toBeDefined()
    barButton('在聊天中定位').click()
    expect(barButton('在聊天中定位')).toBeUndefined()
    expect(bar().querySelector('.pick-at')!.textContent).toBe('1/1')
  })

  test('right-click during selection acts on the selected files, including when another row is under the pointer', async () => {
    await select('a')
    open('c')
    row('b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 20 }))
    expect(menu.labels()).toEqual(['转发', '下载', '设为临时', '设为持续保存', '在聊天中定位', '取消选择'])
    await menu.pick('下载')
    await until('batch download called', () => gugu.files.download.mock.calls.length > 0)
    expect(gugu.files.download).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'c' })])
  })

  test('Shift+F10 opens the focused row menu; Ctrl+A selects only when the list owns the keys', async () => {
    const target = row('a').querySelector<HTMLButtonElement>('.file-open')!
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    // The host's menu takes the keys while it is open; closed, the focus is where it was.
    expect(menu.labels()[0], 'the row menu opens on its first row').toBe('打开')
    await menu.dismiss()
    expect(document.activeElement).toBe(target)
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(picked()).toEqual(['a', 'b', 'c', 'd'])
    pressEscape()
    $('filter').dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(picked()).toEqual([])
  })

  test('box selection still uses the rows crossed, without opening them', async () => {
    for (const [index, id] of ['a', 'b', 'c', 'd'].entries()) {
      vi.spyOn(row(id), 'getBoundingClientRect').mockReturnValue({ left: 0, right: 100, top: index * 30, bottom: index * 30 + 20 } as DOMRect)
    }
    const list = $('file-list')
    list.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }), { pointerType: 'mouse' }))
    list.dispatchEvent(new MouseEvent('pointermove', { clientX: 110, clientY: 55, cancelable: true }))
    list.dispatchEvent(new MouseEvent('pointerup'))
    expect(picked()).toEqual(['a', 'b'])
    expect($('lasso').hidden).toBe(true)
    expect(gugu.files.openWith).not.toHaveBeenCalled()
  })

  test('the phone menu is the same table: no tabs or panes, so another App shows in place; keep is in the details', async () => {
    touch = true
    row('b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const labels = menu.labels()
    expect(labels.slice(0, 2)).toEqual(['打开', '用其他应用打开'])
    expect(labels.at(-1)).toBe('更多')
    expect(menu.labels('更多')).toEqual(expect.arrayContaining(['选择', '详情']))
    expect([...labels, ...menu.labels('更多')]).not.toContain('保留方式')
  })

  test('another kind lets go of what was picked', async () => {
    await select('a')
    $('kinds').querySelector<HTMLButtonElement>('[data-kind="docs"]')!.click()
    expect(bar().hidden).toBe(true)
    $('kinds').querySelector<HTMLButtonElement>('[data-kind="all"]')!.click()
    expect(picked()).toEqual([])
  })
})

describe('转发 (API 23)', () => {
  const menuOf = (id: string) => {
    row(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 20 }))
    return menu.labels()
  }

  test('a file\'s menu: Forward before Download (as a message\'s menu has it), after the ways to open; the host\'s page gets that file', async () => {
    const labels = menuOf('a')
    expect(labels.slice(0, 2)).toEqual(['打开', '打开方式'])
    expect(labels.filter((label) => ['转发', '下载', '复制链接'].includes(label))).toEqual(['转发', '下载', '复制链接'])
    await menu.pick('转发')
    await until('forward asked', () => gugu.files.forward!.mock.calls.length > 0)
    expect(gugu.files.forward).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'a' })])
  })

  test('picked files: one Forward for them all, in the order on screen; the selection is let go once the host\'s page is up', async () => {
    gugu.files.forward!.mockClear()
    await select('c')
    await select('a')
    barButton('转发').click()
    await until('forward asked', () => gugu.files.forward!.mock.calls.length > 0)
    expect(gugu.files.forward).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'c' })])
    await until('let go', () => picked().length === 0)
  })

  test('a host before API 23 (no files.forward): no Forward anywhere, rather than one that fails', async () => {
    const forward = gugu.files.forward
    delete gugu.files.forward
    try {
      expect(menuOf('a')).not.toContain('转发')
      pressEscape()
      await menu.dismiss()
      await select('a')
      expect(barButton('转发')).toBeUndefined()
      expect(barButton('下载')).toBeDefined()
      more().click()
      expect(menu.labels()).toEqual(['设为临时', '设为持续保存', '在聊天中定位'])
      await menu.dismiss()
    } finally {
      gugu.files.forward = forward
    }
  })
})

describe('what is picked, at once', () => {
  test('downloaded together (one 「save to」 for them all), and said how many', async () => {
    await select('a')
    await select('c')
    barButton('下载').click()
    await until('saved', () => banner(), (text) => text === '已保存 2 个文件。')
    expect(gugu.files.download).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'c' })])
  })

  test('made temporary: only my own cloud copies asked for; someone else\'s and one without a copy said apart', async () => {
    for (const id of ['a', 'b', 'c', 'd']) await select(id)
    const reads = gugu.files.list.mock.calls.length
    await pickMore('设为临时')
    await until('the list read again', () => gugu.files.list.mock.calls.length > reads)
    expect(gugu.files.keep).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'c' })], 'temporary')
    await until('said', () => banner(), (text) => text === '已改 2 个。 1 个不是你上传的，没改。 1 个没有云端副本，没改。')
  })

  test('found in the chat one message after another, oldest first: 1/3 ‹ ›', async () => {
    for (const id of ['a', 'b', 'c', 'd']) await select(id)
    await pickMore('在聊天中定位')
    expect(gugu.showMessage).toHaveBeenLastCalledWith('m-d')
    expect(bar().querySelector('.pick-at')!.textContent).toBe('1/3')
    expect(barButton('‹').disabled).toBe(true)
    barButton('›').click()
    expect(gugu.showMessage).toHaveBeenLastCalledWith('m-b')
    barButton('›').click()
    expect(gugu.showMessage).toHaveBeenLastCalledWith('m-a')
    expect(bar().querySelector('.pick-at')!.textContent).toBe('3/3')
    expect(barButton('›').disabled).toBe(true)
    barButton('‹').click()
    expect(gugu.showMessage).toHaveBeenLastCalledWith('m-b')
  })

  test('none from the chat: said so, nothing shown', async () => {
    gugu.showMessage.mockClear()
    await select('c')
    await pickMore('在聊天中定位')
    expect(gugu.showMessage).not.toHaveBeenCalled()
    expect(banner()).toBe('选中的文件都不是从聊天里来的。')
  })

  test('Ctrl+A clears the previous selection’s chat location', async () => {
    await select('a')
    await pickMore('在聊天中定位')
    expect(bar().querySelector('.pick-at')!.textContent).toBe('1/1')
    row('a').querySelector('.file-open')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(picked()).toEqual(['a', 'b', 'c', 'd'])
    expect(bar().querySelector('.pick-at')).toBe(null)
    more().click()
    expect(menu.labels()).toContain('在聊天中定位')
    await menu.dismiss()
  })
})
