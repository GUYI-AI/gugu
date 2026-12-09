import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { GroupAddMenu } from '@/components/chat/GroupAddMenu'
import { GroupFoldersPage } from '@/components/chat/GroupFoldersPage'
import { DropdownMenu, MenuItem } from '@/components/ui/Menu'
import { setLocalePreference } from '@/i18n'
import { ComposerFolderPicker } from '@renderer/features/sessions/composer-device-folder-pickers'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'

const local = 'qa-local'
const remote = 'qa-remote'
const longName = '设计资料整理-and-a-deliberately-long-folder-name-to-check-the-overflow-and-tooltip'
vi.mock('@/store/thisDevice', async original => ({ ...await original<object>(), useThisDeviceId: () => 'qa-local' }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [] }) }))
vi.mock('@/store/contactsContext', async original => ({ ...await original<object>(), useContactList: () => [] }))
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', async original => ({ ...await original<object>(), remoteHostsStore: {
  pickableMachineIds: () => ['qa-remote'], canAddMachine: false,
  device: () => ({ label: 'MacBook Pro 工作电脑', isOnline: true }),
} }))

let root: Root
let host: HTMLDivElement
const capture = import.meta.env.VITE_MENU_WIDTH_CAPTURE

beforeEach(async () => {
  await page.viewport(1280, 800)
  setLocalePreference('zh-CN')
  host = document.body.appendChild(document.createElement('div'))
  host.className = 'gugu-skin emlight'
  document.body.classList.add('gugu-skin', 'emlight')
  host.style.cssText = 'position:fixed;left:96px;top:320px;width:300px'
  root = createRoot(host)
})
afterEach(() => {
  root.unmount(); host.remove(); document.body.classList.remove('gugu-skin', 'emlight')
})

async function readPopup(from: HTMLElement, name: string) {
  const popup = from.closest<HTMLElement>('[role="menu"]')!
  await vi.waitFor(() => {
    expect(popup.getBoundingClientRect().width).toBeGreaterThan(0)
    expect(popup.hasAttribute('data-starting-style')).toBe(false)
  })
  await Promise.all(popup.getAnimations().map(animation => animation.finished))
  const style = getComputedStyle(popup)
  const width = popup.getBoundingClientRect().width
  const min = parseFloat(style.minWidth), max = parseFloat(style.maxWidth)
  if (capture) {
    const natural = popup.cloneNode(true) as HTMLElement
    natural.style.cssText = 'position:fixed;left:-10000px;top:0;width:max-content;min-width:0;max-width:none;max-height:none;visibility:hidden'
    document.body.appendChild(natural)
    console.info(`menu-width ${capture} ${name} actual=${width} natural=${natural.getBoundingClientRect().width} min=${style.minWidth} max=${style.maxWidth}`)
    natural.remove()
    await page.screenshot({ element: popup, path: `__screenshots__/menu-width-unify/${capture}/${name}.png` })
  }
  return { popup, width, min, max }
}

async function closeMenus() {
  await userEvent.keyboard('{Escape}')
  if (document.querySelector('[role="menu"]:not([data-ending-style])')) await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull())
}

it('folder, computer submenu, group plus and the folder row more use the same content-fit bounds', async () => {
  root.render(<SessionLocalizationProvider>
    <ComposerFolderPicker folders={[{ deviceId: local, path: '/work/notes' }, { deviceId: remote, path: `/very/long/${longName}` }]}
      choice={null} available={() => true} canBrowse={() => true} onPick={() => {}} onBrowse={() => {}} />
    <GroupAddMenu chatId="qa-group" canAddMembers />
    <GroupFoldersPage chatId="qa-group" agents={[]} ownerId={null} readOnly={false} onError={() => {}}
      mounts={{ state: 'value', value: [{ chatId: 'qa-group', deviceId: local, path: '/work/notes', createdAt: '2026-12-04' }], stale: false, error: null }} />
  </SessionLocalizationProvider>)
  await page.getByTestId('group-agent-folder-trigger').click()
  const browse = page.getByTestId('group-agent-other-folder')
  await expect.element(browse).toBeVisible()
  const folder = await readPopup(browse.element(), 'folder')
  const longFolder = page.getByText(longName, { exact: true }).element() as HTMLElement
  expect.soft(longFolder.title).toBe(longName)
  expect.soft(getComputedStyle(longFolder).textOverflow).toBe('ellipsis')
  expect.soft(longFolder.scrollWidth).toBeGreaterThan(longFolder.clientWidth)
  await userEvent.hover(browse)
  const computerRow = page.getByRole('menuitem', { name: 'MacBook Pro 工作电脑' })
  await expect.element(computerRow).toBeVisible()
  const computer = await readPopup(computerRow.element(), 'computer-submenu')
  await closeMenus()

  await page.elementLocator(host.querySelector('[data-group-add-menu]')!).click()
  const addMember = page.getByTestId('group-add-members')
  await expect.element(addMember).toBeVisible()
  const plus = await readPopup(addMember.element(), 'group-plus')
  await closeMenus()

  const row = page.getByTestId('group-folder-row')
  await userEvent.hover(row)
  await page.getByTestId('group-folder-more').click()
  const remove = page.getByRole('menuitem')
  await expect.element(remove).toBeVisible()
  const more = await readPopup(remove.element(), 'row-more')
  await closeMenus()

  for (const surface of [folder, computer, plus, more]) {
    expect.soft(Number.isFinite(surface.min)).toBe(true)
    expect.soft(Number.isFinite(surface.max)).toBe(true)
    expect.soft(surface.min).toBe(folder.min)
    expect.soft(surface.max).toBe(folder.max)
    expect.soft(surface.width).toBeGreaterThanOrEqual(folder.min)
    expect.soft(surface.width).toBeLessThanOrEqual(folder.max)
  }
  expect(folder.width).toBeGreaterThan(plus.width)
})

it('the shared menu clamps at a narrow viewport edge, while keeping full accessible labels', async () => {
  await page.viewport(280, 480)
  host.style.left = '8px'; host.style.width = '240px'
  const label = 'A very long menu option that cannot fit inside this viewport without being truncated'
  root.render(<DropdownMenu.Root><DropdownMenu.Trigger>Open</DropdownMenu.Trigger>
    <DropdownMenu.Content align="start"><MenuItem>{label}</MenuItem></DropdownMenu.Content>
  </DropdownMenu.Root>)
  await page.getByRole('button', { name: 'Open' }).click()
  const option = page.getByRole('menuitem', { name: label, exact: true })
  await expect.element(option).toBeVisible()
  const surface = await readPopup(option.element(), 'narrow-viewport')
  expect.soft(surface.width).toBeLessThanOrEqual(264)
  expect.soft(surface.popup.getBoundingClientRect().right).toBeLessThanOrEqual(272)
  expect.soft(option.element().getAttribute('title')).toBe(label)
  await userEvent.keyboard('{Escape}')
  await expect.element(page.getByRole('button', { name: 'Open' })).toHaveFocus()
})
