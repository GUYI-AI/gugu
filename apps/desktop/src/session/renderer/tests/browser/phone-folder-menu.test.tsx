import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { ThemeProvider } from '@/store/theme'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { followRendererSession } from '@/lib/replica'
import { CreateSessionPage } from '@/mobile/agent-watch/CreateSessionPage'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerAgentsCatalog'
import '@/i18n/registerMainCatalog'
import '@/components/session-watch/agent-watch.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

// The real New agent page and folder tree at phone widths; only devices, mounts, the remembered folder and the host answer.
type Last = { deviceId: string; path: string } | undefined
const fixture = vi.hoisted(() => ({ unmount: vi.fn(), owner: '', devices: [] as unknown[], mounts: [] as unknown[], last: undefined as unknown, listed: [] as string[], wake: vi.fn(async () => {}), snapshot: null as { deviceId: string; state: string } | null }))
vi.mock('@/lib/groups/inviteConfirm', async original => ({ ...await original<object>(), confirmNewAgent: async () => ({ confirmed: false }) }))
vi.mock('@/platform', async original => {
  const { platform } = await original<typeof import('@/platform')>()
  return { platform: { ...platform, capabilities: { ...platform.capabilities, phoneAgentHost: true } } }
})
vi.mock('@/store/auth', async original => ({ ...await original<object>(), useAuth: () => ({ user: { id: fixture.owner } }) }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: fixture.devices, phones: [] }) }))
vi.mock('@/components/session-watch/useMachineLabel', () => ({ useMachineLabel: () => ({ label: (device: { label: string }) => device.label, isHome: () => false }) }))
vi.mock('@/lib/cloudComputer', async original => ({ ...await original<object>(), wakeCloudComputer: fixture.wake, readCloudSnapshotNow: async () => fixture.snapshot }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class extends Error { constructor(readonly code: string, message?: string) { super(message) } },
  machineRpc: () => ({ projects: {} }),
  fetchCreateOptions: async () => ({ projects: [], lastUsed: null, harnesses: [{ id: 'codex', name: 'Codex', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: [] }] }),
  fetchCreateModels: async () => ({ harness: 'codex', transport: 'acp', selected: 'm', selectedEffort: null, efforts: [], harnessState: 'ready', harnessAuth: 'signed-in', selectedCredential: 'credentialed', models: [{ id: 'm', name: 'Model', source: 'harness' }] }),
  createSession: vi.fn(), ensureAgentChatOn: vi.fn(),
}))
vi.mock('@/lib/groups/groupMounts', async original => ({ ...await original<object>(), mountFolder: vi.fn(), unmountFolder: fixture.unmount,
  useAgentCreationMounts: () => ({ state: 'value', value: fixture.mounts, stale: false, error: null }) }))
vi.mock('@renderer/features/sessions/group-agent-folder', async original => ({ ...await original<object>(),
  useGroupFolderMemory: () => ({ userId: fixture.owner, memory: { state: 'value', value: fixture.last, stale: false, error: null } }) }))
vi.mock('@/lib/deviceFs', async original => ({ ...await original<object>(), deviceFsListDirectory: async (device: string, { path }: { path: string }) => {
  fixture.listed.push(`${device} ${path}`)
  const at = path === '~' ? '/home/me' : path
  return { result: { path: at, home: '/home/me', entries: (at === '/home/me' ? ['archive', 'books', 'code', 'drafts', 'evals', 'forms', 'games', 'work'] : ['docs', 'src']).map(name => ({ name, kind: 'dir' })) } }
} }))

const computer = (label: string, online = true) => ({ device_id: label, label, hostname: label, platform: 'linux', status: online ? 'online' : 'offline', is_online: online, last_seen_at: '2026-12-01T00:00:00Z', capabilities: { terminals: [], runtimes: ['codex'] } })
const EIGHT = ['build-host-east-1', 'build-host-east-2', 'desk-left', 'desk-right', 'laptop (work)', 'mini', 'studio', 'tower']
const folder = (deviceId: string, path: string, n = 0) => ({ chatId: 'task', deviceId, path, createdAt: `2026-12-01T00:00:${String(n).padStart(2, '0')}Z` })

let root: Root | null = null, host: HTMLDivElement | null = null, sequence = 0, redraw = () => {}
beforeEach(() => { fixture.owner = `folder-menu-${++sequence}`; fixture.last = undefined; fixture.mounts = []; fixture.listed = []; fixture.snapshot = null; fixture.wake.mockReset().mockResolvedValue(undefined) })
afterEach(() => { root?.unmount(); host?.remove(); root = null; host = null; document.documentElement.style.removeProperty('--text-scale') })

const part = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const sheet = () => part('phone-task-folder-card')!
const list = () => sheet().querySelector<HTMLElement>('.gg-phone-composer-sheet-list')!
const rows = (id: string) => [...sheet().querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`)]
const treeRows = () => [...sheet().querySelectorAll<HTMLElement>('ul button')]
const use = () => [...sheet().querySelectorAll('button')].find(button => button.textContent === 'Use this folder')!
const inside = (inner: Element, outer: Element) => { const a = inner.getBoundingClientRect(), b = outer.getBoundingClientRect(); return a.height > 0 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1 }
const whole = (element: Element) => [element, ...element.querySelectorAll('*')].every(one => !(one instanceof HTMLElement) || getComputedStyle(one).textOverflow !== 'ellipsis' || one.scrollWidth <= one.clientWidth)

async function open(devices: object[], { mounts = [], last, width = 360, height = 780, scale, group, locale = 'en-US' }: { group?: { chatId: string; name: string }; mounts?: object[]; last?: Last; width?: number; height?: number; scale?: number; locale?: 'en-US' | 'zh-CN' } = {}) {
  await page.viewport(width, height); setLocalePreference(locale)
  Object.assign(fixture, { devices, mounts, last })
  if (scale) document.documentElement.style.setProperty('--text-scale', String(scale))
  followRendererSession('SIGNED_IN', fixture.owner)
  host = document.body.appendChild(document.createElement('div')); host.dataset.phoneShell = ''; host.dataset.taScope = ''
  host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--ta-panel-bg)'
  root = createRoot(host)
  redraw = () => root!.render(<ThemeProvider><LocalizationProvider><SessionUiTheme theme="light"><MessageProvider locale={locale} translate={translateSessionMessage}>
    <CreateSessionPage agentCardGroup={group} onCreated={() => {}} />
  </MessageProvider></SessionUiTheme></LocalizationProvider></ThemeProvider>)
  redraw()
  await until('the folder control', () => !!part('phone-task-target-place'))
}
async function openMenu() {
  await page.getByTestId('phone-task-target-place').click()
  await until('the menu stands still', () => !!part('phone-task-folder-card') && !sheet().getAnimations().length)
}

it.each([8, 20])('with no folder used yet and %i computers, the first screen is folders of the computer used last', async count => {
  const all = [...EIGHT, ...Array.from({ length: 12 }, (_, n) => `spare-${n}`)].slice(0, count).map(label => computer(label))
  await open(all, { last: { deviceId: 'build-host-east-2', path: '/home/me' } })
  await openMenu()
  await until('its folders', () => treeRows().length === 8)
  expect(fixture.listed).toEqual(['build-host-east-2 /home/me'])
  expect(treeRows().filter(row => inside(row, row.closest('.overflow-auto')!)).length).toBeGreaterThanOrEqual(6)
  expect(rows('phone-task-computer').map(row => row.textContent)).toEqual(['build-host-east-2'])
  expect(inside(use(), sheet())).toBe(true)
  expect([sheet().getBoundingClientRect().left, innerWidth - sheet().getBoundingClientRect().right]).toEqual([8, 8])

  await page.getByTestId('phone-task-computer').click()
  expect(rows('phone-task-browse-folder')).toHaveLength(count)
  expect(rows('phone-task-browse-folder').every(whole)).toBe(true)
  expect(sheet().querySelectorAll('input[type=search]')).toHaveLength(count > 10 ? 1 : 0)
  expect(document.activeElement?.tagName).not.toBe('INPUT')
  await page.getByTestId('phone-task-browse-folder').nth(2).click()
  await until('the other computer\'s folders', () => fixture.listed.includes('desk-left ~') && treeRows().length === 8)
  await page.getByRole('button', { name: 'work', exact: true }).click()
  await until('inside it', () => treeRows().length === 2)
  expect(inside(use(), sheet())).toBe(true)
  await page.elementLocator(use()).click()
  await expect.element(page.getByTestId('phone-task-target-place')).toHaveAccessibleName(/desk-left · work$/)
})

it('when the computer used last is offline, opens on one that is online and lists the offline one last, disabled', async () => {
  await open(EIGHT.map(label => computer(label, label !== 'build-host-east-1')), { last: { deviceId: 'build-host-east-1', path: '/home/me/work' } })
  await openMenu()
  await until('folders', () => treeRows().length === 8)
  expect(fixture.listed).toEqual(['build-host-east-2 ~'])
  await page.getByTestId('phone-task-computer').click()
  const last = rows('phone-task-browse-folder').at(-1)!
  expect([last.textContent, last.disabled]).toEqual(['build-host-east-1Device offline', true])
})

it('with one computer there is no computer to change: its folders, and no line for it', async () => {
  await open([computer('laptop (work)')])
  await openMenu()
  await until('folders', () => treeRows().length === 8)
  expect(rows('phone-task-computer')).toHaveLength(0)
  expect(sheet().querySelector('h2')?.textContent).toBe('Choose a folder')
})

it('offers a sleeping cloud computer, wakes it only when its folders are asked for, and lists them once it is back', async () => {
  const cloud = { ...computer('cloud', false), cloud_computer: 'asleep' }
  await open([cloud])
  await openMenu()
  await until('it is waking', () => !!part('phone-task-folder-waking'))
  expect(fixture.wake).toHaveBeenCalledTimes(1)
  expect(fixture.listed).toEqual([])
  fixture.devices = [{ ...computer('cloud'), cloud_computer: 'awake' }]
  redraw()
  await until('its folders', () => treeRows().length === 8)
})

it('opens on a computer that is awake, and wakes a sleeping one only when picked', async () => {
  await open([{ ...computer('cloud', false), cloud_computer: 'asleep' }, computer('mini')], { last: { deviceId: 'cloud', path: '/home/me' } })
  await openMenu()
  await until('folders of the one awake', () => treeRows().length === 8)
  expect(fixture.listed).toEqual(['mini ~'])
  expect(part('phone-task-folder-waking')).toBeNull()
  await page.getByTestId('phone-task-computer').click()
  await page.getByTestId('phone-task-browse-folder').filter({ hasText: 'cloud' }).click()
  await until('it is waking', () => !!part('phone-task-folder-waking'))
})

it('does not wake again a computer that falls asleep while its folders are open', async () => {
  await open([{ ...computer('cloud'), cloud_computer: 'awake' }])
  await openMenu()
  await until('its folders', () => treeRows().length === 8)
  fixture.devices = [{ ...computer('cloud', false), cloud_computer: 'asleep' }]
  redraw()
  await until('it is said to be asleep', () => !!part('agent-watch-cloud-computer-retry'))
  expect(fixture.wake).not.toHaveBeenCalled()
  await page.getByTestId('agent-watch-cloud-computer-retry').click()
  expect(fixture.wake).toHaveBeenCalledTimes(1)
})

it('keeps the reason of a refused wake after the device stops reading as asleep', async () => {
  const { CloudComputerWakeError } = await import('@gugu/core/cloud/cloudComputer')
  fixture.wake.mockRejectedValue(new CloudComputerWakeError('failed', 'Cloud host failed', 'computer_lost'))
  await open([{ ...computer('cloud', false), cloud_computer: 'asleep' }])
  await openMenu()
  const said = () => part('phone-task-folder-waking')?.textContent ?? ''
  await until('the failure', () => !!part('phone-task-folder-waking') && !part('cloud-wake-steps'))
  const reason = said()
  fixture.devices = [computer('cloud', false)]
  redraw()
  await until('drawn again', () => !!part('phone-task-folder-missing'))
  expect(said()).toBe(reason)
  expect(fixture.wake).toHaveBeenCalledTimes(1)
})

it('lists the folders once a computer whose wake timed out is back, without waking it again', async () => {
  const { CloudComputerWakeError } = await import('@gugu/core/cloud/cloudComputer')
  fixture.wake.mockRejectedValue(new CloudComputerWakeError('timeout', 'Cloud computer did not wake'))
  await open([{ ...computer('cloud', false), cloud_computer: 'asleep' }])
  await openMenu()
  await until('the failure', () => !!part('phone-task-folder-waking') && !part('cloud-wake-steps'))
  expect(fixture.listed).toEqual([])
  fixture.devices = [{ ...computer('cloud'), cloud_computer: 'awake' }]
  redraw()
  await until('its folders', () => treeRows().length === 8)
  expect(part('phone-task-folder-waking')).toBeNull()
  expect(fixture.wake).toHaveBeenCalledTimes(1)
})

it('keeps the folders when the wake times out after the computer is already back', async () => {
  const { CloudComputerWakeError } = await import('@gugu/core/cloud/cloudComputer')
  let timeOut = () => {}
  fixture.wake.mockImplementation(() => new Promise((_, reject) => { timeOut = () => reject(new CloudComputerWakeError('timeout', 'Cloud computer did not wake')) }))
  await open([{ ...computer('cloud', false), cloud_computer: 'asleep' }])
  await openMenu()
  await until('it is waking', () => !!part('phone-task-folder-waking'))
  fixture.devices = [{ ...computer('cloud'), cloud_computer: 'awake' }]
  redraw()
  await until('its folders', () => treeRows().length === 8)
  timeOut()
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(treeRows()).toHaveLength(8)
  expect(part('phone-task-folder-waking')).toBeNull()
  expect([fixture.wake.mock.calls.length, fixture.listed.length]).toEqual([1, 1])
})

it('says why a wake failed when the computer only looked awake', async () => {
  const { CloudComputerWakeError } = await import('@gugu/core/cloud/cloudComputer')
  fixture.wake.mockRejectedValue(new CloudComputerWakeError('timeout', 'Cloud computer did not wake'))
  fixture.snapshot = { deviceId: 'cloud', state: 'asleep' }
  await open([{ ...computer('cloud'), cloud_computer: 'awake' }])
  await openMenu()
  await until('the failure', () => !!part('phone-task-folder-waking') && !part('cloud-wake-steps'))
  expect(fixture.wake).toHaveBeenCalledTimes(1)
})

it('with no computer online the menu does not open and the page says why', async () => {
  await open([computer('laptop (work)', false)])
  await expect.element(page.getByTestId('phone-task-folder-missing')).toHaveTextContent('No computers are online')
  await expect.element(page.getByTestId('phone-task-target-place')).toBeDisabled()
})

it('a chosen computer that goes offline leaves no model words and no loading slot', async () => {
  await open([computer('laptop (work)')], { mounts: [folder('laptop (work)', '/home/me/work')], last: { deviceId: 'laptop (work)', path: '/home/me/work' } })
  await until('the model place beside the folder', () => !!part('phone-task-target-model'))
  fixture.devices = [computer('laptop (work)', false)]
  redraw()
  await until('the page knows it is offline', () => !!part('phone-task-folder-missing'))
  expect(part('phone-task-target-model')).toBeNull()
})

it('shows phone setup for a standalone agent when no computer is available', async () => {
  await open([])
  await expect.element(page.getByTestId('agent-watch-setup-phone')).toBeVisible()
})

it('does not offer phone setup when the agent needs a group folder', async () => {
  await open([], { group: { chatId: 'group', name: 'Project' } })
  await expect.element(page.getByTestId('phone-task-folder-missing')).toHaveTextContent('Once one is online, choose a folder on it here.')
  expect(part('agent-watch-setup-phone')).toBeNull()
})

it('folders used before come first, each with its computer; another folder is one fixed row under them', async () => {
  const long = 'release-notes-with-a-very-long-folder-name-2026-300e606'
  await open(EIGHT.map(label => computer(label, label !== 'tower')), { mounts: [
    folder('build-host-east-1', '/home/me/work', 1), folder('build-host-east-2', '/home/me/work', 2), folder('desk-left', `/home/me/${long}`, 3),
    folder('mini', '/home/me/work', 4), folder('mini', '/home/me/old/work', 5), folder('tower', '/home/me/code', 6),
  ] })
  await openMenu()
  expect(rows('phone-task-folder').map(row => row.textContent)).toEqual([
    'workbuild-host-east-1', 'workbuild-host-east-2', `${long}desk-left`, 'workmini · ~', 'workmini · ~/old', 'codetower · Device offline'])
  expect(rows('phone-task-folder').at(-1)!.disabled).toBe(true)
  expect(part('remove-group-folder')).toBeNull()
  // Its end is still on the row: that is what tells two long names apart.
  const end = [...rows('phone-task-folder')[2]!.querySelectorAll('span')].find(one => one.textContent === '-300e606')!
  expect(end.getBoundingClientRect().right).toBeLessThanOrEqual(rows('phone-task-folder')[2]!.getBoundingClientRect().right)
  expect(whole(end)).toBe(true)
  expect(rows('phone-task-browse-folder')).toHaveLength(0)
  await page.getByTestId('phone-task-other-folder').click()
  await until('the chosen folder\'s computer', () => fixture.listed.includes('build-host-east-1 ~') && treeRows().length === 8)
  await page.getByTestId('phone-task-folder-card-back').click()
  await page.getByTestId('phone-task-folder').nth(3).click()
  await expect.element(page.getByTestId('phone-task-target-place')).toHaveAccessibleName(/mini · work · ~$/)
  expect(part('phone-task-folder-card')).toBeNull()
})

const collisionCases = [
  {
    kind: 'sibling parents',
    folders: ['A', 'B'].map(letter => ({
      path: `/home/me/sibling-project-folder-${letter}/notes`,
      parent: `~/sibling-project-folder-${letter}`,
      glyph: letter,
    })),
  },
  {
    kind: 'short-home aliases',
    folders: ['alice', 'Shared', 'bob'].map(user => ({
      path: `/Users/${user}/team/notes`,
      parent: `…/${user}/team`,
      glyph: user,
    })),
  },
]

function expectVisiblePathGlyph(textHolder: HTMLElement, path: string, glyph: string, bounds: HTMLElement) {
  const text = [...textHolder.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.includes(path))
  expect(text, 'measure the path text, not the separator').toBeDefined()
  const start = text!.textContent!.lastIndexOf(path) + path.lastIndexOf(glyph)
  const word = document.createRange()
  word.setStart(text!, start)
  word.setEnd(text!, start + glyph.length)
  expect(word.toString()).toBe(glyph)
  const box = bounds.getBoundingClientRect()
  const fragments = [...word.getClientRects()]
  expect(fragments.length).toBeGreaterThan(0)
  for (const rect of fragments) {
    expect(rect.width).toBeGreaterThan(0)
    expect(rect.left).toBeGreaterThanOrEqual(box.left - 1)
    expect(rect.right).toBeLessThanOrEqual(box.right + 1)
    expect(rect.top).toBeGreaterThanOrEqual(box.top - 1)
    expect(rect.bottom).toBeLessThanOrEqual(box.bottom + 1)
  }
  expect(textHolder.scrollWidth).toBeLessThanOrEqual(textHolder.clientWidth + 1)
}

it.each(collisionCases)('$kind: shows the work location and keeps each exact choice', async ({ folders }) => {
  await open([computer('mini')], {
    mounts: [folder('mini', '/home/me/unrelated', 1), ...folders.map(({ path }, index) => folder('mini', path, 2 + index))],
    width: 348, height: 694, locale: 'zh-CN',
  })
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  await openMenu()
  const byPath = (path: string) => rows('phone-task-folder').find(row => row.dataset.optionId?.endsWith(path))!
  await page.elementLocator(byPath('/home/me/unrelated')).click()
  const control = page.getByTestId('phone-task-target-place')
  await expect.element(control).toHaveAccessibleName('mini · unrelated')
  expect(part('phone-task-target-caption')?.querySelector('[data-collision-path]')).toBeNull()
  await openMenu()
  for (const { path, parent, glyph } of folders) {
    const row = byPath(path)
    expect(row.getAttribute('aria-checked')).toBe('false')
    const text = [...row.querySelectorAll('span')].find(node => !node.children.length && node.textContent?.includes(parent))!
    expect(text).toBeDefined()
    expectVisiblePathGlyph(text, parent, glyph, text.parentElement!)
  }
  for (const { path, parent, glyph } of folders) {
    await page.elementLocator(byPath(path)).click()
    const label = `mini · notes · ${parent}`
    await expect.element(control).toHaveAccessibleName(label)
    const caption = part('phone-task-target-caption')!
    const place = caption.querySelector<HTMLElement>('[data-testid="phone-task-target-place"][data-collision-path] > .truncate')!
    expect(place.textContent).toBe(`notes · ${parent}`)
    expectVisiblePathGlyph(place, parent, glyph, caption)
    await openMenu()
    expect(rows('phone-task-folder').filter(row => row.getAttribute('aria-checked') === 'true')
      .map(row => row.dataset.optionId)).toEqual([`mini\u0000${path}`])
  }
})

it('search appears from the 11th folder, takes no focus, and stays with the list above the keyboard', async () => {
  await open([computer('mini')], { mounts: Array.from({ length: 11 }, (_, n) => folder('mini', `/home/me/project-${n}`, n)) })
  await openMenu()
  const search = sheet().querySelector<HTMLInputElement>('input[type=search]')!
  await until('the tapped picker starts focus on its frame', () => document.activeElement === sheet())
  expect(document.activeElement).not.toBe(search)
  await page.elementLocator(search).click()
  await page.viewport(360, 444)
  await until('the menu fits what the keyboard leaves', () => sheet().getBoundingClientRect().bottom <= 444)
  expect(sheet().getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
  expect(rows('phone-task-folder').filter(row => inside(row, list())).length).toBeGreaterThanOrEqual(4)
  await page.elementLocator(search).fill('project-10')
  await until('one match', () => rows('phone-task-folder').length === 1)
  expect(inside(search, sheet())).toBe(true)
})

it('the keyboard leaves the path field, the folders and the one action in view', async () => {
  await open(EIGHT.map(label => computer(label)))
  await openMenu()
  await until('folders', () => treeRows().length === 8)
  await page.getByTestId('remote-folder-path-blank').click()
  await page.viewport(360, 444)
  await until('the menu fits what the keyboard leaves', () => sheet().getBoundingClientRect().bottom <= 444)
  expect(inside(part('remote-folder-path-input')!, sheet())).toBe(true)
  // Android: the key must submit the path. "next" would move to the filter, and leaving the field drops what was typed.
  expect((part('remote-folder-path-input')! as HTMLInputElement).enterKeyHint).toBe('go')
  expect(inside(use(), sheet())).toBe(true)
  expect(inside(treeRows()[0]!, sheet())).toBe(true)
})

it('with large system text the row still reads the computer and the folder', async () => {
  await open([computer('east-host-3')], { mounts: [folder('east-host-3', '/home/me/work')], width: 406, height: 880, scale: 1.4 })
  const value = part('phone-task-target-place')!
  expect(value.getAttribute('aria-label')).toContain('east-host-3 · work')
  expect(whole(value)).toBe(true)
})

it.each([
  ['/home/me/Downloads/Sketch-RTS-上下戳与头部修订-300e606b9c4411', 'Downloads'],
  ['/home/me/a-parent-folder-with-a-very-long-name-of-its-own/src', 'a-parent-folder-with-a-very-long-name-of-its-own'],
])('%s is one line: the levels further up go first, and the folders get the height', async (path, parent) => {
  await open([computer('MacBook Air'), computer('mini')], { last: { deviceId: 'MacBook Air', path }, width: 375, height: 817 })
  await openMenu()
  await until('its folders', () => treeRows().length === 2)
  const bar = part('remote-folder-path-blank')!.parentElement!, box = bar.getBoundingClientRect()
  const crumbs = [...bar.querySelectorAll('button')], middle = (element: Element) => { const r = element.getBoundingClientRect(); return (r.top + r.bottom) / 2 }
  expect(box.height).toBeLessThanOrEqual(44)
  for (const one of [...crumbs, part('remote-folder-home')!, part('remote-folder-new')!]) expect(Math.abs(middle(one) - middle(bar))).toBeLessThanOrEqual(1)
  expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
  // The current folder is in view whole or ends in an ellipsis, and the one above it can still be tapped.
  const current = crumbs.find(one => one.textContent === path.split('/').at(-1))!
  expect(current.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 0.5)
  expect(current.getBoundingClientRect().width).toBeGreaterThan(24)
  // A wider screen brings them back, a narrow one leaves them out again.
  const omitted = () => part('remote-folder-path-omitted')
  await page.viewport(900, 817)
  await until('the levels further up are back', () => !omitted() && sheet().textContent!.includes('home'))
  await page.viewport(375, 817)
  await until('they are left out again', () => !!omitted())
  // The levels left out are one tap away: the whole path, to read or to edit.
  await page.getByTestId('remote-folder-path-omitted').click()
  expect((part('remote-folder-path-input') as HTMLInputElement).value).toBe(path)
  await userEvent.keyboard('{Escape}')
  await page.getByRole('button', { name: parent, exact: true }).click()
  await until('the folder above', () => fixture.listed.at(-1) === `MacBook Air ${path.slice(0, path.lastIndexOf('/'))}`)
})


it('unlinks only the offline group mount with the same path, without browsing or picking it', async () => {
  const desk = folder('desk', '/work/project')
  const away = folder('tower', desk.path)
  await open([computer('desk'), computer('tower', false)], {
    group: { chatId: 'task', name: 'Project' }, mounts: [desk, away], last: away,
  })
  fixture.unmount.mockResolvedValueOnce(undefined)
  await openMenu()
  expect(rows('phone-task-folder').map(row => row.disabled)).toEqual([false, true])
  await page.getByTestId('remove-group-folder').click()
  await expect.element(page.getByTestId('group-folder-removal')).toHaveTextContent('tower · /work/project')
  expect(fixture.unmount).not.toHaveBeenCalled()
  await page.getByTestId('confirm-group-folder-removal').click()
  await expect.poll(() => fixture.unmount.mock.calls).toEqual([[{ chatId: 'task', deviceId: 'tower', path: desk.path }]])
  fixture.mounts = [desk]
  redraw()
  await openMenu()
  expect(rows('phone-task-folder').map(row => row.textContent)).toEqual(['projectdesk'])
  expect(fixture.listed).toEqual([])
})
