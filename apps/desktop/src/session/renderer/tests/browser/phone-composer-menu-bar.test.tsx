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
it.each([true])('group=%s: the session controls stay visible without moving or replacing the input during composition', async group => {
  await page.viewport(390, 844); setLocalePreference('zh-CN'); document.documentElement.dataset.theme = 'dark'; document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  const tokens = Array.from({ length: 12 }, (_, i) => ({ id: `fixture-${i}`, name: `正在检查图片的智能体 ${i}`, avatarUrl: null, avatarSeed: `fixture-${i}` }))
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
  expect(row.getBoundingClientRect().height).toBe(32)
  expect(row.hidden).toBe(false)
  expect(input.getBoundingClientRect().top).toBe(initialTop)
  expect(input.querySelector('[contenteditable]')).toBe(editor)
  expect(document.activeElement).toBe(editor); expect(blur).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled()
  expect(viewport.getBoundingClientRect().bottom).toBe(dock.getBoundingClientRect().bottom)
  if (group) expect(harness.container.querySelector('[data-running-bar-slot]')!.getBoundingClientRect().bottom).toBeLessThan(viewport.getBoundingClientRect().bottom)
  editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' })); editor.blur()
  expect(row.getBoundingClientRect().height).toBe(32)
  expect(input.getBoundingClientRect().top).toBe(initialTop)
})

// Owner 2026-11-16 13:29 supersedes the earlier attachment-only DM menu.
it('human direct messages keep the plus inside the draft card and open the attachment tray', async () => {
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
  const box = harness.container.querySelector<HTMLElement>('[data-slot="composer"]')!.getBoundingClientRect()
  const card = harness.container.querySelector<HTMLElement>('[data-slot="composer-bar"]')!.getBoundingClientRect()
  expect([clip.left, clip.bottom]).toEqual([card.left + 4, card.bottom - 8])
  const text = input.querySelector('[contenteditable]')!.getBoundingClientRect()
  expect(clip.right, 'the plus stays off the draft').toBeLessThanOrEqual(text.left)
  expect(clip.left).toBeGreaterThanOrEqual(box.left); expect(clip.right).toBeLessThanOrEqual(box.right)
  expect(clip.top).toBeGreaterThanOrEqual(box.top); expect(clip.bottom).toBeLessThanOrEqual(box.bottom)
  await page.getByTestId('chat-composer-attach-menu').click()
  await expect.element(page.getByTestId('chat-composer-attach-panel')).toBeVisible()
  for (const name of ['photos', 'camera', 'file']) expect(document.querySelector(`[data-testid="chat-composer-attach-${name}"]`)).not.toBeNull()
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
  const plus = page.getByTestId('chat-composer-attach-menu')
  await plus.click()
  const recent = page.getByRole('region', { name: '最近照片' })
  await expect.element(recent).toBeVisible()
  const first = recent.getByRole('button', { name: photos[0].name })
  const staged = () => harness!.container.querySelectorAll('[data-slot="composer-attachment"]').length
  await until('the visible thumbnail is loaded', () => media.thumbnail.mock.calls.some(([id]) => id === '1'))
  await until('the next visible tile is loaded', () => media.thumbnail.mock.calls.some(([id]) => id === '2'))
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
  await expect.element(page.getByRole('button', { name: '发送消息' })).toBeDisabled()
  media.list.mockResolvedValue([])
  await plus.click()
  await plus.click()
  await expect.element(page.getByTestId('chat-composer-attach-photos')).toBeVisible()
  await expect.element(recent).not.toBeInTheDocument()
})

it('the tray keeps the keyboard\'s place before and after photos are allowed', async () => {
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
  const tray = () => harness!.container.querySelector<HTMLElement>('.gg-phone-composer-panel')!
  await expect.element(page.getByTestId('chat-composer-attach-panel')).toBeVisible()
  await waitForEntranceSettled(tray())
  expect(media.ask).toHaveBeenCalledOnce()
  expect(tray().getBoundingClientRect().height).toBe(296)
  expect(tray().querySelector('.gg-phone-recent-photos')).toBeNull()
  allow()
  await until('the photos are shown', () => !!tray().querySelector('.gg-phone-recent-photo'))
  expect(tray().getBoundingClientRect().height).toBe(296)
})

it.each([
  { width: 347, theme: 'light', safeBottom: 0 }, { width: 347, theme: 'dark', safeBottom: 0 },
  { width: 390, theme: 'light', safeBottom: 0 }, { width: 390, theme: 'dark', safeBottom: 0 },
  { width: 347, theme: 'light', safeBottom: 24 }, { width: 390, theme: 'dark', safeBottom: 24 },
])('keeps one scrolling strip under the attachment actions at $width px ($theme, safe $safeBottom)', async ({ width, theme, safeBottom }) => {
  await page.viewport(width, 844)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = theme
  document.documentElement.setAttribute('data-phone-shell', '')
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: safeBottom, left: 0, right: 0 } })
  media.available = true
  media.list.mockResolvedValue(Array.from({ length: 20 }, (_, index) => ({
    width: 4000, height: 3000, id: String(index + 1), version: `attachment-grid-${index + 1}`, name: `photo-${index + 1}.png`, mime_type: 'image/png',
  })))
  media.thumbnail.mockResolvedValue('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><path fill="#269" d="M0 0h200v200H0z"/><path fill="#fc0" d="M0 0h100v200H0z"/></svg>'))
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <LocalizationProvider><ChatBottomDock reserve={false}>
    <ChatMessageComposer chatId="photo-grid-geometry" currentUserId="owner" onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
  </ChatBottomDock></LocalizationProvider>)
  await page.getByTestId('chat-composer-attach-menu').click()
  const tray = page.getByTestId('chat-composer-attach-panel').element()
  // The tray rises like the keyboard; its measured place is where that ends.
  await waitForEntranceSettled(tray.closest<HTMLElement>('.gg-phone-composer-panel')!)
  await until('single strip', () => tray.querySelectorAll('.gg-phone-recent-photo').length === 20)
  expect(tray.getAttribute('aria-label')).toBe('附件')
  expect(tray.closest('.gg-phone-composer-panel'), 'the attachments take the keyboard\'s place').not.toBeNull()
  const strip = tray.querySelector<HTMLElement>('.gg-phone-recent-strip')!
  const tiles = [...strip.querySelectorAll('button')]
  const top = strip.getBoundingClientRect().top
  expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth)
  expect(strip.scrollHeight).toBe(strip.clientHeight)
  expect(strip.getBoundingClientRect().bottom).toBeLessThanOrEqual(844 - safeBottom)
  const actions = [...tray.querySelectorAll('.gg-phone-attach-actions button')]
  expect(actions.map(button => button.textContent)).toEqual(['相册', '拍照', '文件'])
  for (const action of actions) {
    expect(action.getBoundingClientRect().top).toBe(actions[0].getBoundingClientRect().top)
    expect(action.getBoundingClientRect().bottom).toBeLessThan(top)
  }
  for (const tile of tiles) {
    const box = tile.getBoundingClientRect()
    expect([box.top, box.width, box.height]).toEqual([top + 2, 64, 64])
  }
  await until('first thumbnail', () => !!tiles[0].querySelector('img')?.naturalWidth)
  expect(media.thumbnail).toHaveBeenCalledWith('1', Math.ceil(64 * window.devicePixelRatio * 4 / 3))
  expect(getComputedStyle(tiles[0].querySelector('img')!).objectFit).toBe('cover')
  expect(tiles.at(-1)!.querySelector('img')).toBeNull()
  strip.scrollLeft = strip.scrollWidth
  await until('last thumbnail after horizontal scroll', () => !!tiles.at(-1)!.querySelector('img')?.naturalWidth)
  expect(tiles.at(-1)!.getBoundingClientRect().right).toBeLessThanOrEqual(strip.getBoundingClientRect().right)
  expect(strip.getBoundingClientRect().top).toBe(top)
  expect(tray.scrollWidth).toBe(tray.clientWidth)
  if (import.meta.env.VITE_PHONE_CHAT_ACTIONS_CAPTURE) {
    await page.screenshot({ path: `__screenshots__/phone-chat-actions/d2-layout-real/${width}-${theme}-attach.png`, animations: 'disabled' })
  }
})

it('dismissal closes the attachment tray and a reopen reads the photos again', async () => {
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
  const plus = page.getByTestId('chat-composer-attach-menu')
  await plus.click()
  await expect.element(page.getByRole('button', { name: 'tray-before.png' })).toBeVisible()
  dismiss.current!()
  await expect.element(plus).toHaveAttribute('aria-expanded', 'false')
  await expect.element(page.getByTestId('chat-composer-attach-panel')).not.toBeInTheDocument()
  media.list.mockResolvedValue([photo('after')])
  await plus.click()
  await expect.element(page.getByRole('button', { name: 'tray-after.png' })).toBeVisible()
  expect(document.querySelector('[aria-label="tray-before.png"]')).toBeNull()
})
