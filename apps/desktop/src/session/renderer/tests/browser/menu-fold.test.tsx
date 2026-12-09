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
import { ComposerFolderPicker } from '@renderer/features/sessions/composer-device-folder-pickers'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { setLocalePreference } from '@/i18n'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'

vi.mock('@/store/thisDevice', async original => ({ ...await original<object>(), useThisDeviceId: () => 'local' }))
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { pickableMachineIds: () => [], canAddMachine: false } }))

let root: Root | null = null
beforeEach(() => page.viewport(1280, 800))
afterEach(() => { root?.unmount(); root = null })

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

// Task U: the existing folder picker, real menu rows and production CSS. No app launch or fake layout arithmetic.
test.each([0, 1, 11])('folder menu with %i rows follows shared sizing and its pinned footer aligns with folder labels', async count => {
  setLocalePreference('zh-CN')
  const host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'position:fixed;left:40px;bottom:40px'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider><ComposerFolderPicker
    folders={Array.from({ length: count }, (_, i) => ({ deviceId: 'local', path: `/work/folder-${i}` }))}
    choice={null} available={() => true} canBrowse={() => true} onPick={() => {}} onBrowse={() => {}} open
  /></SessionLocalizationProvider>)
  await expect.element(page.getByTestId('group-agent-other-folder')).toBeVisible()
  const popup = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]')!
  await vi.waitFor(() => expect(popup.getBoundingClientRect().width).toBeGreaterThan(0))
  await vi.waitFor(() => expect(popup.hasAttribute('data-starting-style')).toBe(false))
  await Promise.all(popup.getAnimations().map(animation => animation.finished))
  const bounds = getComputedStyle(popup)
  const width = popup.getBoundingClientRect().width
  expect.soft(bounds.minWidth).toBe('160px')
  expect.soft(bounds.maxWidth).toBe('280px')
  expect.soft(width).toBeGreaterThanOrEqual(160)
  if (count > 10) expect.soft(width).toBe(280)
  else expect.soft(width).toBeLessThan(280)
  const footer = page.getByTestId('group-agent-other-folder').element()
  expect.soft(footer.querySelector('.gg-menu-item-icon svg')).toBeNull()
  if (count) {
    const label = popup.querySelector<HTMLElement>('[role="menuitemradio"] .gg-menu-item-label')!
    expect.soft(footer.querySelector('.gg-menu-item-label')!.getBoundingClientRect().left).toBe(label.getBoundingClientRect().left)
    const before = footer.getBoundingClientRect().bottom
    popup.scrollTop = popup.scrollHeight
    await new Promise(requestAnimationFrame)
    if (count > 10) expect.soft(popup.scrollTop).toBeGreaterThan(0)
    // Chromium rounds the popup scroll offset separately from its positioned fractional geometry.
    expect.soft(Math.abs(footer.getBoundingClientRect().bottom - before)).toBeLessThan(1)
  } else {
    expect.soft(popup.querySelectorAll('[role^="menuitem"]').length).toBe(1)
    expect.soft(popup.querySelector('input')).toBeNull()
    expect.soft(getComputedStyle(footer.parentElement!).borderTopWidth).toBe('0px')
  }
  root.unmount(); root = null; host.remove()
})
