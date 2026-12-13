import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { PhoneComposerControl, PhoneComposerControlRow } from '@/mobile/composer/PhoneComposerControls'
import { RunningBarSlot, RunningTokenBar } from '@/components/RunningTokenBar'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const media = vi.hoisted(() => ({
  available: false,
  ask: vi.fn(async () => {}),
  list: vi.fn(),
  thumbnail: vi.fn(),
  file: vi.fn(),
}))
vi.mock('@/mobile/phone-device/recentPhotos', () => ({
  recentPhotosAvailable: () => media.available,
  askForRecentPhotosOnce: media.ask,
  readRecentPhotos: media.list,
  readRecentPhotoThumbnail: media.thumbnail,
  readRecentPhotoFile: media.file,
}))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(async () => { harness?.cleanup(); media.available = false; document.documentElement.removeAttribute('data-phone-shell'); await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } }) })
it.each([true])('group=%s: the input composer menu bar collapses fully without moving or replacing the input', async group => {
  await page.viewport(390, 844); setLocalePreference('zh-CN'); document.documentElement.dataset.theme = 'dark'; document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  const tokens = Array.from({ length: 12 }, (_, i) => ({ id: `fixture-${i}`, name: `正在检查图片的智能体 ${i}`, avatarUrl: null, avatarSeed: `fixture-${i}`, stateKey: 'running' as const, toolCount: 0, lastActiveAt: null }))
  await renderWithAppProviders(harness, <LocalizationProvider>
    <div data-testid="message-viewport" style={{ flex: '1', minHeight: 0, overflow: 'auto' }}><div style={{ height: 1500 }} /><img alt="last test image" width="280" height="180" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='280' height='180'%3E%3Crect width='280' height='180' fill='blue'/%3E%3C/svg%3E" /></div>
    <ChatBottomDock reserve={false} above={group ? <RunningBarSlot><RunningTokenBar tokens={tokens} previewChatId={null} /></RunningBarSlot> : undefined}>
      <div data-chat-composer="">
        {group && <PhoneComposerControlRow><PhoneComposerControl label="话题" testId="fixture-topics" onClick={() => {}} /></PhoneComposerControlRow>}
        <ChatMessageComposer chatId="menu-bar-test" currentUserId="owner" isGroupChat={group} onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
      </div>
    </ChatBottomDock>
  </LocalizationProvider>)
  await until('real editor', () => !!harness!.container.querySelector('[contenteditable]'))
  const row = harness.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!
  const input = harness.container.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const editor = input.querySelector<HTMLElement>('[contenteditable]')!
  editor.blur(); await until('idle menu', () => !row.hasAttribute('data-editing'))
  const initialTop = input.getBoundingClientRect().top
  const viewport = harness.container.querySelector<HTMLElement>('[data-testid="message-viewport"]')!
  const dock = harness.container.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
  // The dock floats over the messages like desktop: they run under the running row and the menu.
  expect(getComputedStyle(dock).position).toBe('absolute')
  expect(viewport.getBoundingClientRect().bottom).toBe(dock.getBoundingClientRect().bottom)
  expect(harness!.container.querySelector('[data-phone-attachment]')).not.toBeNull()
  const blur = vi.fn(), ended = vi.fn(); editor.addEventListener('blur', blur); editor.addEventListener('compositionend', ended)
  editor.focus(); editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhong' }))
  await until('hidden menu', () => row.hasAttribute('data-editing'))
  expect(row.getBoundingClientRect().height).toBe(0)
  expect(row.hidden).toBe(true)
  expect(input.getBoundingClientRect().top).toBe(initialTop)
  expect(input.querySelector('[contenteditable]')).toBe(editor)
  expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled()
  expect(viewport.getBoundingClientRect().bottom).toBe(dock.getBoundingClientRect().bottom)
  if (group) expect(harness.container.querySelector('[data-running-bar-slot]')!.getBoundingClientRect().bottom).toBeLessThan(viewport.getBoundingClientRect().bottom)
  editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' })); editor.blur()
  await until('restored menu', () => !row.hasAttribute('data-editing'))
  expect(row.getBoundingClientRect().height).toBeGreaterThan(40)
  expect(input.getBoundingClientRect().top).toBe(initialTop)
})

// Owner 2026-11-16 13:29 supersedes the earlier attachment-only DM menu.
it('human direct messages keep the shared paperclip inside the composer and open the existing panel', async () => {
  await page.viewport(390, 844); setLocalePreference('zh-CN'); document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><ChatBottomDock reserve={false}>
    <ChatMessageComposer chatId="human-direct" currentUserId="owner" onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
  </ChatBottomDock></LocalizationProvider>)
  await until('actual direct composer', () => !!harness!.container.querySelector('[contenteditable]'))
  expect(harness.container.querySelector('[data-phone-composer-controls]')).toBeNull()
  const input = harness.container.querySelector<HTMLElement>('[data-slot="composer-input"]')!
  const attachment = harness!.container.querySelector<HTMLElement>('[data-phone-attachment]')!
  expect(input.querySelector('[contenteditable]')?.textContent).toBe('')
  expect(harness!.container.querySelector('[data-phone-editor-toggle]')).toBeNull()
  const clip = attachment.getBoundingClientRect()
  // The group's row: the paperclip sits in the composer's tool row, outside the input.
  const box = harness.container.querySelector<HTMLElement>('[data-slot="composer"]')!.getBoundingClientRect()
  const field = input.getBoundingClientRect()
  expect(clip.left >= field.right || clip.top >= field.bottom, 'the paperclip is beside or under the input').toBe(true)
  expect(clip.left).toBeGreaterThanOrEqual(box.left); expect(clip.right).toBeLessThanOrEqual(box.right)
  expect(clip.top).toBeGreaterThanOrEqual(box.top); expect(clip.bottom).toBeLessThanOrEqual(box.bottom)
  await page.getByTestId('chat-composer-attach-menu').click()
  await expect.element(page.getByTestId('chat-composer-attach-panel')).toBeVisible()
  for (const name of ['photos', 'camera', 'file']) expect(harness.container.querySelector(`[data-testid="chat-composer-attach-${name}"]`)).not.toBeNull()
})

it('selects and removes multiple photos inside one open panel and retains the independent send action', async () => {
  await page.viewport(390, 844)
  setLocalePreference('zh-CN')
  document.documentElement.setAttribute('data-phone-shell', '')
  media.available = true
  const photos = Array.from({ length: 16 }, (_, index) => ({
    id: String(index + 1), version: `photo-${index + 1}:1`, name: `photo-${index + 1}.png`, mime_type: 'image/png',
  }))
  media.list.mockResolvedValue(photos)
  media.thumbnail.mockResolvedValue(null)
  media.file.mockImplementation(async ({ name }: { name: string }) => new File(['fixture'], name, { type: 'image/png' }))
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><ChatBottomDock reserve={false}>
    <ChatMessageComposer chatId="recent-photo-test" currentUserId="owner" onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
  </ChatBottomDock></LocalizationProvider>)
  const paperclip = page.getByTestId('chat-composer-attach-menu')
  await paperclip.click()
  const recent = page.getByRole('region', { name: '最近照片' })
  await expect.element(recent).toBeVisible()
  const first = recent.getByRole('button', { name: photos[0].name })
  const staged = () => harness!.container.querySelectorAll('[data-slot="composer-attachment"]').length
  await until('the visible thumbnail is loaded', () => media.thumbnail.mock.calls.some(([id]) => id === '1'))
  await until('the final tile of row three is loaded', () => media.thumbnail.mock.calls.some(([id]) => id === '12'))
  expect(media.thumbnail.mock.calls.some(([id]) => id === '13')).toBe(false)
  await first.click()
  await until('the photo is staged', () => staged() === 1)
  await expect.element(recent).toBeVisible()
  await expect.element(first).toHaveAttribute('aria-pressed', 'true')
  expect(getComputedStyle(first.element(), '::after').borderWidth).toBe('2px')
  expect(getComputedStyle(first.element(), '::after').pointerEvents).toBe('none')
  await expect.element(page.getByRole('button', { name: '发送消息' })).toBeEnabled()
  const second = recent.getByRole('button', { name: photos[1].name })
  await second.click()
  await until('both photos are staged without closing the panel', () => staged() === 2)
  await first.click()
  await second.click()
  await until('both selections are removed', () => staged() === 0)
  await expect.element(recent).toBeVisible()
  await expect.element(first).toHaveAttribute('aria-pressed', 'false')
  await expect.element(page.getByRole('button', { name: '发送消息' })).not.toBeInTheDocument()
  media.list.mockResolvedValue([])
  await paperclip.click()
  await paperclip.click()
  await expect.element(page.getByTestId('chat-composer-attach-photos')).toBeVisible()
  await expect.element(recent).not.toBeInTheDocument()
})

it('without photos the tray is only its action row, and takes the keyboard\'s height once photos are allowed', async () => {
  await page.viewport(375, 817)
  document.documentElement.setAttribute('data-phone-shell', '')
  media.available = true
  media.list.mockResolvedValue([])
  media.thumbnail.mockResolvedValue(null)
  let allow!: () => void
  const answered = new Promise<void>(resolve => { allow = resolve })
  media.ask.mockClear().mockImplementationOnce(async () => { await answered; media.list.mockResolvedValue([{ id: '1', version: 'allowed:1', name: 'photo-1.png', mime_type: 'image/png' }]) })
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end'
  await renderWithAppProviders(harness, <LocalizationProvider><ChatBottomDock reserve={false}>
    <ChatMessageComposer chatId="no-photos" currentUserId="owner" onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
  </ChatBottomDock></LocalizationProvider>)
  await page.getByTestId('chat-composer-attach-menu').click()
  const tray = () => harness!.container.querySelector('.gg-phone-composer-panel')!
  await waitForEntranceSettled(tray())
  expect(media.ask).toHaveBeenCalledOnce()
  expect(tray().getBoundingClientRect().height).toBe(41)
  allow()
  await until('the photos are shown', () => !!tray().querySelector('.gg-phone-recent-photo'))
  await waitForEntranceSettled(tray())
  expect(tray().getBoundingClientRect().height).toBe(296)
})

it.each([
  { width: 347, theme: 'light', safeBottom: 0 }, { width: 347, theme: 'dark', safeBottom: 0 },
  { width: 390, theme: 'light', safeBottom: 0 }, { width: 390, theme: 'dark', safeBottom: 0 },
  { width: 347, theme: 'light', safeBottom: 24 }, { width: 390, theme: 'dark', safeBottom: 24 },
])('keeps three complete photo rows above the fixed 40px attachment bar at $width px ($theme, safe $safeBottom)', async ({ width, theme, safeBottom }) => {
  await page.viewport(width, 844)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = theme
  document.documentElement.setAttribute('data-phone-shell', '')
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: safeBottom, left: 0, right: 0 } })
  media.available = true
  media.list.mockResolvedValue(Array.from({ length: 20 }, (_, index) => ({
    id: String(index + 1), version: `attachment-grid-${index + 1}`, name: `photo-${index + 1}.png`, mime_type: 'image/png',
  })))
  media.thumbnail.mockResolvedValue('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><path fill="#269" d="M0 0h200v200H0z"/><path fill="#fc0" d="M0 0h100v200H0z"/></svg>'))
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <LocalizationProvider><ChatBottomDock reserve={false}>
    <ChatMessageComposer chatId="photo-grid-geometry" currentUserId="owner" onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
  </ChatBottomDock></LocalizationProvider>)
  await page.getByTestId('chat-composer-attach-menu').click()
  await until('photo grid', () => harness!.container.querySelectorAll('.gg-phone-recent-photo').length === 20)
  const tray = harness.container.querySelector('.gg-phone-composer-panel')!
  expect(tray.getAnimations().map(rise => rise.effect!.getTiming().duration), 'with no keyboard up the tray rises over the signed 250ms').toEqual([250])
  await waitForEntranceSettled(tray)
  const inPanel = (selector: string) => harness!.container.querySelector<HTMLElement>(selector)!
  const box = (selector: string) => inPanel(selector).getBoundingClientRect()
  const grid = inPanel('.gg-phone-recent-grid')
  const tiles = [...grid.querySelectorAll('button')].map(tile => tile.getBoundingClientRect())
  expect(getComputedStyle(grid).gap).toBe('2px')
  expect(tiles.slice(0, 4).every(tile => tile.top === tiles[0].top)).toBe(true)
  expect(tiles[11].bottom).toBe(grid.getBoundingClientRect().bottom)
  expect(tiles[0].height).toBe((grid.getBoundingClientRect().height - 6) / 3)
  expect(tiles[12].top).toBeGreaterThanOrEqual(grid.getBoundingClientRect().bottom)
  const scrollport = inPanel('.gg-phone-composer-panel-scroll')
  expect(scrollport.getBoundingClientRect().left).toBe(0)
  expect(scrollport.getBoundingClientRect().right).toBe(width)
  expect(tiles[0].left).toBe(0)
  expect(tiles[3].right).toBe(width)
  await until('all three visible rows have decoded thumbnails', () => [...grid.querySelectorAll('img')].filter(image => image.complete && image.naturalWidth > 0).length === 12)
  for (const image of grid.querySelectorAll('img')) {
    const cell = image.parentElement!.getBoundingClientRect()
    const frame = image.getBoundingClientRect()
    expect(frame.left).toBe(cell.left)
    expect(frame.top).toBe(cell.top)
    expect(frame.width).toBe(cell.width)
    expect(frame.height).toBe(cell.height)
    expect(getComputedStyle(image).objectFit).toBe('cover')
  }
  const tileCenterY = tiles[0].top + tiles[0].height / 2
  expect(document.elementFromPoint(1, tileCenterY)?.closest('button')).toBe(grid.querySelectorAll('button')[0])
  expect(document.elementFromPoint(width - 1, tileCenterY)?.closest('button')).toBe(grid.querySelectorAll('button')[3])
  expect(scrollport.scrollWidth).toBe(scrollport.clientWidth)
  expect(scrollport.scrollLeft).toBe(0)
  grid.querySelectorAll('button')[0].focus()
  grid.querySelectorAll('button')[3].focus()
  expect(scrollport.scrollLeft).toBe(0)
  const bar = box('.gg-phone-attach-bar')
  expect(bar.left).toBe(0)
  expect(bar.right).toBe(width)
  expect(bar.height).toBe(40)
  const photo = inPanel('[data-testid="chat-composer-attach-photos"]')
  expect(photo.querySelector('svg circle')?.getAttribute('r')).toBe('2')
  expect(photo.getBoundingClientRect().width).toBe(72)
  expect(getComputedStyle(photo).fontWeight).toBe('400')
  expect(getComputedStyle(photo).lineHeight).toBe('normal')
  expect(getComputedStyle(photo).borderWidth).toBe('0px')
  expect(getComputedStyle(photo).color).toBe(new Map([['light', 'rgb(10, 10, 10)'], ['dark', 'rgb(250, 250, 250)']]).get(theme))
  expect(inPanel('[data-testid="chat-composer-attach-camera"]').querySelector('svg path')?.getAttribute('d')).toContain('M14.5 4h-5')
  expect(inPanel('[data-testid="chat-composer-attach-file"]').querySelector('svg path')?.getAttribute('d')).toContain('m16 6-8.41')
  expect(bar.top).toBeCloseTo(grid.getBoundingClientRect().bottom, 0)
  expect(box('[data-testid="chat-composer-attach-original"]').right).toBeGreaterThan(box('[data-testid="chat-composer-attach-file"]').right)
  grid.scrollTop = grid.scrollHeight
  await until('the last photo loads after scrolling', () => !!grid.querySelectorAll('button')[19].querySelector('img'))
  expect(grid.querySelectorAll('button')[19].getBoundingClientRect().bottom).toBeLessThanOrEqual(grid.getBoundingClientRect().bottom)
  expect(box('.gg-phone-attach-bar').top).toBe(bar.top)
  expect(scrollport.scrollLeft).toBe(0)
  grid.scrollTop = 0
  await until('the first photo row returns without horizontal movement', () => grid.scrollTop === 0)
  expect(scrollport.scrollLeft).toBe(0)
  if (import.meta.env.VITE_PHONE_CHAT_ACTIONS_CAPTURE) {
    await page.screenshot({ path: `__screenshots__/phone-chat-actions/d2-layout-real/${width}-${theme}-attach.png`, animations: 'disabled' })
  }
})

it('the signed tray falls over 250ms with the editor, and a reopen on the way down turns it round and reads the photos again', async () => {
  await page.viewport(390, 844)
  setLocalePreference('zh-CN')
  document.documentElement.setAttribute('data-phone-shell', '')
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 24, left: 0, right: 0 } })
  media.available = true
  const photo = (id: string) => ({ id, version: `tray-${id}`, name: `tray-${id}.png`, mime_type: 'image/png' })
  media.list.mockReset()
  media.list.mockResolvedValue([photo('before')])
  media.thumbnail.mockResolvedValue('data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/%3E')
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end'
  const dismiss = { current: null as (() => void) | null }
  await renderWithAppProviders(harness, <LocalizationProvider><ChatBottomDock reserve={false} inFlow>
    <ChatMessageComposer chatId="tray-motion" currentUserId="owner" mobileDismissRef={dismiss} onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
  </ChatBottomDock></LocalizationProvider>)
  const paperclip = page.getByTestId('chat-composer-attach-menu')
  const tray = () => harness!.container.querySelector<HTMLElement>('.gg-phone-composer-panel')
  const height = () => tray()!.getBoundingClientRect().height
  const at = (time: number) => { for (const motion of tray()!.getAnimations()) { motion.pause(); motion.currentTime = time } }
  await paperclip.click()
  await until('the first photo', () => !!harness!.container.querySelector('[aria-label="tray-before.png"]'))
  await waitForEntranceSettled(tray()!)
  const open = height()

  dismiss.current!()
  await until('the tray starts to fall', () => tray()?.dataset.phonePanelMotion === 'falls')
  expect(tray()!.getAnimations().map(motion => motion.effect!.getTiming().duration)).toEqual([250])
  expect(tray()!.inert, 'a closing tray takes no press').toBe(true)
  await expect.element(paperclip).toHaveAttribute('aria-expanded', 'false')
  at(125)
  const halfway = height()
  expect(halfway).toBeGreaterThan(24)
  expect(halfway).toBeLessThan(open)

  media.list.mockResolvedValue([photo('after')])
  await paperclip.click()
  await until('the reopened tray', () => tray()?.dataset.phonePanelMotion === 'returns')
  at(0)
  expect(height(), 'it turns round where it was').toBeCloseTo(halfway, 0)
  await until('the photos of this opening', () => !!harness!.container.querySelector('[aria-label="tray-after.png"]'))
  expect(harness.container.querySelector('[aria-label="tray-before.png"]')).toBeNull()
  for (const motion of tray()!.getAnimations()) motion.finish()
  expect(height()).toBe(open)

  dismiss.current!()
  await until('the tray is gone after its fall', () => !tray())
})
