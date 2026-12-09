import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { GroupAddMenu } from '@/components/chat/GroupAddMenu'
import { GroupFoldersPage } from '@/components/chat/GroupFoldersPage'
import { DropdownMenu, DropdownMenuItem, MenuItem, MenuSearch, MenuSubmenu, useMenuSearch } from '@/components/ui/Menu'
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


const shortOption = 'Short match'
const searchOptions = [longName, shortOption, ...Array.from({ length: 9 }, (_, index) => `Option ${index}`)]

function SearchWidthFixture({ nested }: { nested: boolean }) {
  const { search, shown } = useMenuSearch(searchOptions, value => value)
  const rows = shown.map(value => <MenuItem key={value}>{value}</MenuItem>)
  return <DropdownMenu.Root><DropdownMenu.Trigger>Open search menu</DropdownMenu.Trigger>
    <DropdownMenu.Content align="start">
      {nested ? <MenuSubmenu label="Search many options" search={search} data-testid="menu-width-search-fold">{rows}</MenuSubmenu>
        : <>{search && <MenuSearch {...search} />}{rows}</>}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}

it.each([false, true])('searchable menu keeps 280px as filtering changes its results (nested=%s)', async nested => {
  root.render(<SearchWidthFixture nested={nested} />)
  await page.getByRole('button', { name: 'Open search menu' }).click()
  const fold = page.getByTestId('menu-width-search-fold')
  if (nested) await expect.element(fold).toBeVisible()
  const parent = nested ? await readPopup(fold.element(), 'nested-search-parent') : null
  if (nested) await userEvent.hover(fold)
  const input = page.getByRole('textbox')
  await expect.element(input).toBeVisible()
  const surface = await readPopup(input.element(), nested ? 'nested-search' : 'main-search')
  expect.soft(surface.width).toBe(280)
  await expect.element(page.getByRole('menuitem', { name: longName, exact: true })).toHaveAttribute('title', longName)
  await input.fill(shortOption)
  const short = page.getByRole('menuitem', { name: shortOption, exact: true })
  await expect.element(short).toBeVisible()
  expect.soft(short.element().hasAttribute('title')).toBe(false)
  expect.soft(surface.popup.getBoundingClientRect().width).toBe(280)
  await input.fill('zzzzzzz-not-in-the-list')
  await expect.element(short).not.toBeInTheDocument()
  expect.soft(surface.popup.getBoundingClientRect().width).toBe(280)
  if (parent) expect.soft(parent.popup.getBoundingClientRect().width).toBe(parent.width)
  else {
    await page.viewport(280, 480)
    await vi.waitFor(() => expect(surface.popup.getBoundingClientRect().width).toBeLessThanOrEqual(264))
    expect(surface.popup.getBoundingClientRect().right).toBeLessThanOrEqual(272)
  }
})

it('implicit titles follow actual clipping on resize and do not override explicit titles', async () => {
  const label = 'A reasonably wide menu row that fits'
  root.render(<DropdownMenu.Root><DropdownMenu.Trigger>Open title test</DropdownMenu.Trigger>
    <DropdownMenu.Content align="start">
      <MenuItem>{label}</MenuItem>
      <MenuItem title="Explicit help">Always help</MenuItem>
      <MenuItem title="">No implicit tooltip even when this row is too long to fit</MenuItem>
      <DropdownMenuItem title="">This other wrapped row also deliberately suppresses the native tooltip</DropdownMenuItem>
    </DropdownMenu.Content>
  </DropdownMenu.Root>)
  await page.getByRole('button', { name: 'Open title test' }).click()
  const row = page.getByRole('menuitem', { name: label, exact: true })
  await expect.element(row).toBeVisible()
  const before = await readPopup(row.element(), 'title-desktop')
  const text = row.element().querySelector<HTMLElement>('.gg-menu-item-label')!
  expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth)
  expect.soft(row.element().hasAttribute('title')).toBe(false)
  await expect.element(page.getByRole('menuitem', { name: 'Always help' })).toHaveAttribute('title', 'Explicit help')
  await page.viewport(200, 480)
  await vi.waitFor(() => expect(before.popup.getBoundingClientRect().width).toBeLessThanOrEqual(184))
  await expect.element(row).toHaveAttribute('title', label)
  expect(text.scrollWidth).toBeGreaterThan(text.clientWidth)
  for (const option of [/No implicit tooltip/, /This other wrapped row/]) {
    const explicit = page.getByRole('menuitem', { name: option }).element()
    expect.soft(explicit.getAttribute('title')).toBe('')
    expect.soft(explicit.querySelector('[title]')).toBeNull()
  }
  await page.viewport(1280, 800)
  await vi.waitFor(() => expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth))
  expect.soft(row.element().hasAttribute('title')).toBe(false)
})
