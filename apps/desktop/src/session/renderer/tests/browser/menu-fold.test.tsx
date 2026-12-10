/**
 * 折叠是不是真能用:真指针悬浮展开、里面的行点了收起整个菜单且动作生效,键盘同样走得到。
 * jsdom 的合成事件看不到 Base UI 的悬浮和两层菜单的开合,所以放在真浏览器里。
 */
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import '@/styles/tokens.css'
import '@renderer/index.css'
import { Menu, MenuFold, MenuItem } from '@/components/ui/Menu'
import { TooltipProvider } from '@/components/ui/Tooltip'
import { ComposerFolderPicker, type ComposerFolderPlace } from '@renderer/features/sessions/composer-device-folder-pickers'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { setLocalePreference } from '@/i18n'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'

vi.mock('@/store/thisDevice', async original => ({ ...await original<object>(), useThisDeviceId: () => 'local' }))
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { pickableMachineIds: () => [], canAddMachine: false, device: (id: string) => ({ label: id }) } }))

let root: Root | null = null
let folderHost: HTMLElement | undefined
beforeEach(() => page.viewport(1280, 800))
afterEach(() => { root?.unmount(); root = null; folderHost?.remove(); folderHost = undefined })

function mount(rows: string[]) {
  const onClose = vi.fn()
  const onRow = vi.fn()
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<Menu x={40} y={40} onClose={onClose}>
    <MenuItem data-testid="first" onClick={() => onRow('first')}>First</MenuItem>
    <MenuFold label="More" data-testid="fold">
      {rows.map((row) => <MenuItem key={row} data-testid={row} onClick={() => onRow(row)}>{row}</MenuItem>)}
    </MenuFold>
  </Menu>)
  return { onClose, onRow }
}

test('hovering the fold opens its rows beside it; a click runs the row and closes the whole menu', async () => {
  const { onClose, onRow } = mount(['a', 'b'])
  await expect.element(page.getByTestId('fold')).toBeVisible()
  expect(document.querySelector('[data-testid="a"]')).toBeNull()
  await userEvent.hover(page.getByTestId('fold'))
  await expect.element(page.getByTestId('b')).toBeVisible()
  const fold = page.getByTestId('fold').element().getBoundingClientRect()
  expect(page.getByTestId('b').element().getBoundingClientRect().left).toBeGreaterThanOrEqual(fold.right - 8)
  await userEvent.click(page.getByTestId('b'))
  expect(onRow).toHaveBeenCalledWith('b')
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
})

test('the keyboard reaches folded rows', async () => {
  const { onRow } = mount(['a', 'b'])
  await expect.element(page.getByTestId('fold')).toBeVisible()
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}')
  await expect.element(page.getByTestId('a')).toBeVisible()
  await vi.waitFor(() => expect(document.activeElement?.getAttribute('data-testid')).toBe('a'))
  await userEvent.keyboard('{ArrowLeft}')
  await vi.waitFor(() => expect(document.querySelector('[data-testid="a"]')).toBeNull())
  // Enter only after the reopened submenu has moved focus onto its first row: typed in one go, Enter can land while
  // focus is still on the fold trigger, and nothing runs.
  await userEvent.keyboard('{ArrowRight}')
  await vi.waitFor(() => expect(document.activeElement?.getAttribute('data-testid')).toBe('a'))
  await userEvent.keyboard('{Enter}')
  await vi.waitFor(() => expect(onRow).toHaveBeenCalledWith('a'))
})

test('a lone row stays in place and an empty fold draws nothing', async () => {
  mount(['only'])
  await expect.element(page.getByTestId('only')).toBeVisible()
  expect(document.querySelector('[data-testid="fold"]')).toBeNull()
  root?.unmount()
  mount([])
  await expect.element(page.getByTestId('first')).toBeVisible()
  expect(document.querySelector('[data-testid="fold"]')).toBeNull()
})

test('a phone has no hover and no room for a second layer: the rows stay flat', async () => {
  await page.viewport(390, 800)
  mount(['a', 'b'])
  await expect.element(page.getByTestId('a')).toBeVisible()
  await expect.element(page.getByTestId('b')).toBeVisible()
  expect(document.querySelector('[data-testid="fold"]')).toBeNull()
})

function folderOptions(count: number) {
  return Array.from({ length: count }, (_, i) => ({ deviceId: 'local', path: `/work/folder-${i}` }))
}

async function mountFolderPicker(folders: ComposerFolderPlace[], available: (folder: ComposerFolderPlace) => boolean = () => true, onPick = vi.fn()) {
  root?.unmount()
  folderHost?.remove()
  setLocalePreference('zh-CN')
  folderHost = document.body.appendChild(document.createElement('div'))
  folderHost.style.cssText = 'position:fixed;left:40px;bottom:40px'
  root = createRoot(folderHost)
  root.render(<TooltipProvider delay={0} closeDelay={0}><SessionLocalizationProvider><ComposerFolderPicker
    folders={folders} choice={null} available={available} canBrowse={() => true} onPick={onPick} onBrowse={() => {}} open
  /></SessionLocalizationProvider></TooltipProvider>)
  await expect.element(page.getByTestId('group-agent-other-folder')).toBeVisible()
  const popup = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]')!
  await vi.waitFor(() => expect(popup.getBoundingClientRect().width).toBeGreaterThan(0))
  await vi.waitFor(() => expect(popup.hasAttribute('data-starting-style')).toBe(false))
  await Promise.all(popup.getAnimations().map(animation => animation.finished))
  return popup
}

// Task U: the existing folder picker, real menu rows and production CSS. No app launch or fake layout arithmetic.
test.each([0, 1, 11])('folder menu with %i rows follows shared 240px sizing and its pinned footer aligns with folder labels', async count => {
  const popup = await mountFolderPicker(folderOptions(count))
  expect.soft(popup.getBoundingClientRect().width).toBe(240)
  const footer = page.getByTestId('group-agent-other-folder').element()
  expect.soft(footer.querySelector('.gg-menu-item-icon svg')).toBeNull()
  if (count) {
    const label = popup.querySelector<HTMLElement>('[role="menuitemradio"] .gg-menu-item-label')!
    expect.soft(footer.querySelector('.gg-menu-item-label')!.getBoundingClientRect().left).toBe(label.getBoundingClientRect().left)
  } else {
    expect.soft(popup.querySelectorAll('[role^="menuitem"]').length).toBe(1)
    expect.soft(popup.querySelector('input')).toBeNull()
    expect.soft(getComputedStyle(footer.parentElement!).borderTopWidth).toBe('0px')
  }
})

function folderMenuEdges(popup: HTMLElement) {
  const search = popup.querySelector<HTMLElement>('.gg-menu-search')!
  const footer = page.getByTestId('group-agent-other-folder').element().parentElement!
  return { search, footer }
}

function expectFullWidthFolderMenuEdges(popup: HTMLElement, search: HTMLElement, footer: HTMLElement) {
  for (const edge of [search, footer]) {
    expect.soft(edge.getBoundingClientRect().left).toBeCloseTo(popup.getBoundingClientRect().left, 1)
    expect.soft(edge.getBoundingClientRect().right).toBeCloseTo(popup.getBoundingClientRect().right, 1)
  }
  expect.soft(getComputedStyle(search).borderBottomWidth).toBe('1px')
  expect.soft(getComputedStyle(footer).borderTopWidth).toBe('1px')
}

test('long folder picker scrolls only the rows and both dividers keep the full popup width', async () => {
  const popup = await mountFolderPicker(folderOptions(30))
  const { search, footer } = folderMenuEdges(popup)
  const input = search.querySelector('input')!
  const countRows = () => popup.querySelectorAll('[role="menuitemradio"]').length
  await userEvent.fill(input, 'folder-29')
  await vi.waitFor(() => expect(countRows()).toBe(1))
  expectFullWidthFolderMenuEdges(popup, search, footer)
  const shortEdgeWidths = [search.offsetWidth, footer.offsetWidth]
  await userEvent.clear(input)
  await vi.waitFor(() => expect(countRows()).toBe(30))

  const first = popup.querySelector<HTMLElement>('[role="menuitemradio"]')!
  const scroller = popup.querySelector<HTMLElement>('[data-slot="folder-menu-list"]')!
  expectFullWidthFolderMenuEdges(popup, search, footer)
  expect.soft([search.offsetWidth, footer.offsetWidth]).toEqual(shortEdgeWidths)
  expect.soft(popup.offsetWidth - popup.clientWidth).toBe(0)
  expect.soft(scroller).not.toBe(popup)

  const searchTop = search.getBoundingClientRect().top
  const footerBottom = footer.getBoundingClientRect().bottom
  const firstTop = first.getBoundingClientRect().top
  scroller.scrollTop = scroller.scrollHeight
  await new Promise(requestAnimationFrame)
  expect(scroller.scrollTop).toBeGreaterThan(50)
  expect.soft(first.getBoundingClientRect().top).toBeLessThan(firstTop - 50)
  expect.soft(popup.scrollTop).toBe(0)
  expect.soft(search.getBoundingClientRect().top).toBeCloseTo(searchTop, 1)
  expect.soft(footer.getBoundingClientRect().bottom).toBeCloseTo(footerBottom, 1)
  expectFullWidthFolderMenuEdges(popup, search, footer)

  await userEvent.click(input)
  await userEvent.keyboard('{ArrowDown}')
  await vi.waitFor(() => expect(document.activeElement).toBe(first))
  const scrollerRect = scroller.getBoundingClientRect()
  const firstRect = first.getBoundingClientRect()
  expect(firstRect.top).toBeGreaterThanOrEqual(scrollerRect.top - 0.5)
  expect(firstRect.bottom).toBeLessThanOrEqual(scrollerRect.bottom + 0.5)
})

test('offline folders keep their disabled color and hover details without choosing the folder', async () => {
  const onPick = vi.fn()
  const popup = await mountFolderPicker([
    { deviceId: 'Offline computer', path: '/work/offline-folder' },
    { deviceId: 'local', path: '/work/online-folder' },
  ], folder => folder.deviceId === 'local', onPick)
  const offline = popup.querySelector<HTMLElement>('[data-disabled][role="menuitemradio"]')!
  const available = popup.querySelector<HTMLElement>('[role="menuitemradio"]:not([data-disabled])')!
  const [name, subtitle] = offline.querySelector('.gg-menu-item-label')!.children
  expect(offline.textContent).toContain('离线')
  expect(offline.getAttribute('aria-disabled')).toBe('true')
  expect(popup.querySelector('[title]')).toBeNull()
  expect(getComputedStyle(name!).color).toBe(getComputedStyle(offline).color)
  expect(getComputedStyle(subtitle!).color).toBe(getComputedStyle(name!).color)
  expect(getComputedStyle(available.querySelector('.gg-menu-item-label')!.firstElementChild!).color).not.toBe(getComputedStyle(name!).color)
  const wrapper = page.elementLocator(offline.parentElement!)
  await userEvent.hover(wrapper)
  const hint = await vi.waitFor(() => {
    const node = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]:not([data-ending-style])')
    expect(node?.textContent).toContain('/work/offline-folder')
    expect(node?.textContent).toContain('Offline computer')
    return node!
  })
  await expect.element(page.elementLocator(hint)).toBeVisible()
  await userEvent.click(wrapper)
  expect(onPick).not.toHaveBeenCalled()
})
