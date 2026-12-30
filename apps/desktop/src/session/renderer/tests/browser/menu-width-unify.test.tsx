import { waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { GroupAddMenu } from '@/components/chat/GroupAddMenu'
import { GroupFoldersPage } from '@/components/chat/GroupFoldersPage'
import { DropdownMenu, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, MenuItem, MenuSearch, MenuSubmenu, useMenuSearch } from '@/components/ui/Menu'
import { TooltipProvider } from '@/components/ui/Tooltip'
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
const longName = 'RepresentativeUnbrokenFolderNameForMeasuringClippingAtTheFixedMenuWidth'
const longDeviceName = 'RepresentativeUnbrokenComputerNameForMeasuringClippingAtTheFixedSubmenuWidth'
vi.mock('@/store/thisDevice', async original => ({ ...await original<object>(), useThisDeviceId: () => 'qa-local' }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [] }) }))
vi.mock('@/store/contactsContext', async original => ({ ...await original<object>(), useContactList: () => [] }))
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', async original => ({ ...await original<object>(), remoteHostsStore: {
  pickableMachineIds: () => ['qa-remote'], canAddMachine: false,
  device: () => ({ label: longDeviceName, isOnline: true }),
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

/** Group rendered text rects by their line tops, without counting a folder subtitle as part of its name. */
function textLineCount(label: Element): number {
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT)
  const tops: number[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    for (const rect of range.getClientRects()) {
      if (rect.width > 0 && rect.height > 0 && !tops.some(top => Math.abs(top - rect.top) < 1)) tops.push(rect.top)
    }
  }
  return tops.length
}

function assertClipped(label: Element) {
  const text = label as HTMLElement
  expect.soft(getComputedStyle(text).textOverflow).toBe('ellipsis')
  expect.soft(text.scrollWidth).toBeGreaterThan(text.clientWidth)
  expect.soft(textLineCount(text)).toBe(1)
}

const textLabel = (row: Element) => row.querySelector<HTMLElement>('.gg-menu-item-label')!
const activeTooltip = () => document.querySelector<HTMLElement>('[data-slot="tooltip-content"]:not([data-ending-style])')

async function expectTooltipText(text: string) {
  const tip = await vi.waitFor(() => {
    const node = activeTooltip()
    expect(node?.textContent).toContain(text)
    return node!
  })
  await expect.element(page.elementLocator(tip)).toBeVisible()
}

async function readPopup(from: Element, name: string) {
  const popup = from.closest<HTMLElement>('[role="menu"]')!
  await vi.waitFor(() => {
    expect(popup.getBoundingClientRect().width).toBeGreaterThan(0)
  })
  await waitForEntranceSettled(popup)
  const width = popup.getBoundingClientRect().width
  if (capture) {
    await page.screenshot({ element: popup, path: `__screenshots__/menu-width-unify/${capture}/${name}.png` })
  }
  return { popup, width }
}

async function closeMenus() {
  await userEvent.keyboard('{Escape}')
  if (document.querySelector('[role="menu"]:not([data-ending-style])')) await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull())
}

it.each(['zh-CN', 'en-US'] as const)('actual folder, computer, group plus and row more have fixed widths (%s)', async locale => {
  setLocalePreference(locale)
  root.render(<TooltipProvider delay={0} closeDelay={0}><SessionLocalizationProvider>
    <ComposerFolderPicker folders={[{ deviceId: local, path: '/work/notes' }, { deviceId: remote, path: `/very/long/${longName}` }]}
      choice={null} available={() => true} canBrowse={() => true} onPick={() => {}} onBrowse={() => {}} />
    <GroupAddMenu chatId="qa-group" canAddMembers />
    <GroupFoldersPage chatId="qa-group" agents={[]} ownerId={null} readOnly={false} onError={() => {}}
      mounts={{ state: 'value', value: [{ chatId: 'qa-group', deviceId: local, path: '/work/notes', createdAt: '2026-12-04' }], stale: false, error: null }} />
  </SessionLocalizationProvider></TooltipProvider>)
  await page.getByTestId('group-agent-folder-trigger').click()
  const browse = page.getByTestId('group-agent-other-folder')
  await expect.element(browse).toBeVisible()
  const folder = await readPopup(browse.element(), `${locale}-folder`)
  const longFolder = page.getByText(longName, { exact: true }).element()
  expect.soft(folder.width).toBe(240)
  assertClipped(longFolder)
  const folderRow = longFolder.closest<HTMLElement>('[role="menuitemradio"]')!
  assertClipped(textLabel(folderRow).children[1]!)
  expect.soft(folderRow.closest('[title]')).toBeNull()
  await userEvent.hover(page.elementLocator(longFolder))
  await expectTooltipText(`/very/long/${longName}`)
  await expectTooltipText(longDeviceName)
  await userEvent.hover(browse)
  const computerRow = page.getByRole('menuitem', { name: longDeviceName, exact: true })
  await expect.element(computerRow).toBeVisible()
  const computer = await readPopup(computerRow.element(), `${locale}-computer-submenu`)
  // A computer list is as wide as its names, up to a bound.
  expect.soft(computer.width).toBe(420)
  assertClipped(textLabel(computerRow.element()))
  expect.soft(computerRow.element().querySelector('[title]')).toBeNull()
  await closeMenus()

  await page.elementLocator(host.querySelector('[data-group-add-menu]')!).click()
  const addMember = page.getByTestId('group-add-members')
  await expect.element(addMember).toBeVisible()
  expect.soft((await readPopup(addMember.element(), `${locale}-group-plus`)).width).toBe(240)
  await closeMenus()

  await userEvent.hover(page.getByTestId('group-folder-row'))
  await page.getByTestId('group-folder-more').click()
  const remove = page.getByRole('menuitem')
  await expect.element(remove).toBeVisible()
  expect.soft((await readPopup(remove.element(), `${locale}-row-more`)).width).toBe(240)
  await closeMenus()
})

it('narrow menus clip only the label and use Gugu hints for long names and explicit explanations', async () => {
  await page.viewport(200, 480)
  host.style.left = '8px'; host.style.width = '160px'
  const label = 'A very long menu option that needs its original full name on hover'
  root.render(<TooltipProvider delay={0} closeDelay={0}><DropdownMenu.Root><DropdownMenu.Trigger>Open</DropdownMenu.Trigger>
    <DropdownMenu.Content align="start" className="whitespace-nowrap">
      <MenuItem shortcut="Ctrl+K" checked submenu>{label}</MenuItem>
      <MenuItem>Short</MenuItem><MenuItem title="Existing explanation">Explicit title</MenuItem>
    </DropdownMenu.Content>
  </DropdownMenu.Root></TooltipProvider>)
  await page.getByRole('button', { name: 'Open' }).click()
  const option = page.getByRole('menuitemradio', { name: label, exact: true })
  await expect.element(option).toBeVisible()
  const surface = await readPopup(option.element(), 'narrow-viewport')
  expect.soft(surface.width).toBe(184)
  expect.soft(surface.popup.getBoundingClientRect().right).toBeLessThanOrEqual(192)
  const clipped = textLabel(option.element())
  assertClipped(clipped)
  expect.soft(surface.popup.querySelector('[title]')).toBeNull()
  const marks = Array.from(option.element().children).slice(1)
  expect.soft(marks).toHaveLength(3)
  for (const mark of marks) {
    expect.soft(getComputedStyle(mark).flexShrink).toBe('0')
    expect.soft(mark.getBoundingClientRect().right).toBeLessThanOrEqual(surface.popup.getBoundingClientRect().right)
  }
  await userEvent.hover(page.elementLocator(clipped))
  await expectTooltipText(label)
  await userEvent.hover(page.getByText('Short', { exact: true }))
  await vi.waitFor(() => expect(activeTooltip()).toBeNull())
  await userEvent.hover(page.getByText('Explicit title', { exact: true }))
  await expectTooltipText('Existing explanation')
  await userEvent.hover(page.getByText('Short', { exact: true }))
  await vi.waitFor(() => expect(activeTooltip()).toBeNull())
  await userEvent.keyboard('{Escape}')
  await expect.element(page.getByRole('button', { name: 'Open' })).toHaveFocus()
})

it('the split dropdown submenu wrapper uses the same 200px width for a short option', async () => {
  root.render(<DropdownMenu.Root><DropdownMenu.Trigger>Open split menu</DropdownMenu.Trigger>
    <DropdownMenu.Content><DropdownMenuSub><DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
      <DropdownMenuSubContent><MenuItem>One</MenuItem></DropdownMenuSubContent>
    </DropdownMenuSub></DropdownMenu.Content>
  </DropdownMenu.Root>)
  await page.getByRole('button', { name: 'Open split menu' }).click()
  const more = page.getByRole('menuitem', { name: 'More', exact: true })
  await expect.element(more).toBeVisible()
  expect.soft((await readPopup(more.element(), 'split-primary')).width).toBe(240)
  await userEvent.hover(more)
  const one = page.getByRole('menuitem', { name: 'One', exact: true })
  await expect.element(one).toBeVisible()
  expect((await readPopup(one.element(), 'split-submenu')).width).toBe(200)
})

const shortOption = 'Short match'
const longOption = 'RepresentativeUnbrokenGenericOptionThatMustClipInsideEitherFixedMenuWidth'
const searchOptions = [longOption, shortOption, ...Array.from({ length: 9 }, (_, index) => `Option ${index}`)]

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

it.each([false, true])('searchable menu keeps its fixed tier as filtering changes its results (nested=%s)', async nested => {
  root.render(<SearchWidthFixture nested={nested} />)
  await page.getByRole('button', { name: 'Open search menu' }).click()
  const fold = page.getByTestId('menu-width-search-fold')
  if (nested) await expect.element(fold).toBeVisible()
  const parent = nested ? await readPopup(fold.element(), 'nested-search-parent') : null
  if (nested) await userEvent.hover(fold)
  const input = page.getByRole('textbox')
  await expect.element(input).toBeVisible()
  const surface = await readPopup(input.element(), nested ? 'nested-search' : 'main-search')
  const expected = nested ? 200 : 240
  expect.soft(surface.width).toBe(expected)
  const long = page.getByRole('menuitem', { name: longOption, exact: true })
  await expect.element(long).toBeVisible()
  assertClipped(textLabel(long.element()))
  expect.soft(long.element().hasAttribute('title')).toBe(false)
  await input.fill(shortOption)
  const short = page.getByRole('menuitem', { name: shortOption, exact: true })
  await expect.element(short).toBeVisible()
  expect.soft(textLineCount(short.element())).toBe(1)
  expect.soft(surface.popup.getBoundingClientRect().width).toBe(expected)
  await input.fill('zzzzzzz-not-in-the-list')
  await expect.element(short).not.toBeInTheDocument()
  expect.soft(surface.popup.getBoundingClientRect().width).toBe(expected)
  if (parent) expect.soft(parent.popup.getBoundingClientRect().width).toBe(240)
})
