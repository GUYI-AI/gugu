import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatMessageComposer, type ChatMessageComposerProps } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { pressBack } from '@/components/ui/sheetStack'
import { getRendererSession, publishRendererSession } from '@/lib/sessionPublication'
import type { Session } from '@supabase/supabase-js'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

const { personalPage, picked, stage } = vi.hoisted(() => ({ personalPage: vi.fn(), picked: vi.fn(), stage: vi.fn() }))
vi.mock('@/lib/stickers/stickerLibraryRepository', async original => ({
  ...await original<object>(), listStickerPage: personalPage, markStickerPicked: picked, stageStickerFile: stage,
}))

let root: Root
let host: HTMLDivElement
const send = vi.fn<ChatMessageComposerProps['onSend']>(async () => {})
const attach = vi.fn<NonNullable<ChatMessageComposerProps['onSendAttachments']>>(async () => {})
const trigger = () => page.getByTestId('chat-composer-expressions')
const editor = () => page.getByTestId('chat-composer')
const dialog = () => page.getByRole('dialog', { name: 'Emoji & stickers' })
const favorites = () => dialog().getByRole('tab', { name: 'Favorites', exact: true })
const submit = () => page.getByRole('button', { name: 'Send message', exact: true })
function mount(props: Partial<ChatMessageComposerProps> = {}) {
  const owner = props.currentUserId === undefined ? 'expressions-owner' : props.currentUserId
  if (owner !== getRendererSession()?.user.id) publishRendererSession(owner ? 'SIGNED_IN' : 'SIGNED_OUT',
    owner ? { user: { id: owner }, access_token: 'fixture-only' } as Session : null)
  root.render(<LocalizationProvider>
    <ChatMessageComposer chatId="expressions-test" currentUserId="expressions-owner" onSend={send} {...props} />
  </LocalizationProvider>)
}
beforeEach(async () => {
  await page.viewport(1100, 750)
  setLocalePreference('en-US')
  host = document.createElement('div')
  host.style.cssText = 'position:absolute;top:110px;width:700px'
  document.body.appendChild(host)
  root = createRoot(host)
  const c = new OffscreenCanvas(96, 96); c.getContext('2d')!.fillRect(0, 0, 96, 96)
  const thumb = await c.convertToBlob()
  personalPage.mockImplementation(async (_owner, f) => ({ items: f.view === 'recent' ? [] : [{ id: 'controlled-sticker', name: 'Party cat', tags: [], thumbnail: thumb }], next: null }))
  stage.mockResolvedValue(new File([thumb], "Party cat.png", { type: "image/png" }))
  picked.mockResolvedValue(undefined)
  vi.clearAllMocks()
})
afterEach(() => { root.unmount(); host.remove(); publishRendererSession('SIGNED_OUT', null); document.documentElement.removeAttribute('data-phone-shell') })

it('inserts a searched emoji at the caret; only submitting the draft sends it', async () => {
  mount()
  await editor().fill('A B')
  await userEvent.keyboard('{End}{ArrowLeft}{ArrowLeft}')
  await trigger().click()
  await expect.element(dialog()).toBeVisible()
  expect(dialog().getByRole('tab', { name: 'Favorites', exact: true }).elements()).toHaveLength(0)
  const search = dialog().getByRole('searchbox')
  await search.fill('love')
  await userEvent.keyboard('{ArrowDown}{Enter}')
  await until('emoji is inserted between the existing letters', () => editor().element().textContent === 'A❤️ B')
  await expect.element(dialog()).toBeVisible()
  await userEvent.keyboard('{Enter}')
  await until('a second pick appends at the same caret', () => editor().element().textContent === 'A❤️❤️ B')
  expect(send).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  await submit().click()
  await until('draft is sent', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][0]).toBe('A❤️❤️ B')
})

it('hides the empty recent section and shows Unicode picks there on reopen', async () => {
  mount({ currentUserId: 'emoji-history-owner', chatId: 'emoji-history-chat' })
  await trigger().click()
  await expect.element(dialog().getByRole('heading', { name: 'All emoji', exact: true })).toBeVisible()
  expect(dialog().getByRole('region', { name: 'Recently used', exact: true }).elements()).toHaveLength(0)
  await dialog().getByRole('searchbox').fill('love')
  await dialog().getByRole('button', { name: 'Add Love to draft', exact: true }).click()
  await expect.element(dialog()).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await trigger().click()
  const recent = dialog().getByRole('region', { name: 'Recently used', exact: true })
  await expect.element(recent.getByRole('button', { name: 'Add Love to draft', exact: true })).toBeVisible()
  expect(send).not.toHaveBeenCalled()
})

it('sends the saved image on first click without sending, clearing or attaching the existing text draft', async () => {
  mount({ chatId: 'sticker-one-tap', currentUserId: 'owner', isGroupChat: true, onSendAttachments: attach,
    personalStickerShelf: true, whisperTarget: { userId: 'peer', displayName: 'Peer' } })
  await editor().fill('For you'); await trigger().click()
  await until('the three expression tabs are shown', () => dialog().getByRole('tab').elements().length === 3)
  expect(dialog().getByRole('tab').elements().map(x => x.getAttribute('aria-label'))).toEqual(['Emoji', 'Favorites', 'Pigeon stickers'])
  await favorites().click()
  await dialog().getByRole('button', { name: 'Send Party cat' }).click()
  await until('sent the isolated sticker, not the draft', () => attach.mock.calls.length === 1 && !dialog().elements().length)
  expect(stage).toHaveBeenCalledWith('owner', 'controlled-sticker', expect.any(AbortSignal))
  expect(attach).toHaveBeenCalledWith([expect.objectContaining({name:'Party cat.png', type:'image/png'})], { isWhisper: true, toUserIds: ['peer'], replyToMessageId: undefined, isSticker: true })
  expect(editor().element().textContent).toBe('For you')
  expect(send).not.toHaveBeenCalled()
})

it('sends one public attachment marked for presentation with no gallery reference, caption or pending draft text', async () => {
  mount({ chatId: 'public-group', isGroupChat: true, currentUserId: 'owner', personalStickerShelf: true, onSendAttachments: attach })
  await editor().fill('not part of this message'); await trigger().click(); await favorites().click()
  await dialog().getByRole('button', { name: 'Send Party cat' }).click()
  await until('one normal image', () => attach.mock.calls.length === 1 && !dialog().elements().length)
  const [files, options] = attach.mock.calls[0]!
  expect(files).toHaveLength(1); expect(files[0]).toBeInstanceOf(File); expect(files[0]!.type).toBe('image/png')
  expect(options).toEqual({ isWhisper: false, toUserIds: [], replyToMessageId: undefined, isSticker: true })
  expect(editor().element().textContent).toBe('not part of this message')
  expect(send).not.toHaveBeenCalled()
})

it('sends an ordinary picked PNG as an unmarked attachment even when both sticker shelves are enabled', async () => {
  mount({ chatId: 'ordinary-group-image', currentUserId: 'owner', isGroupChat: true, personalStickerShelf: true, onSendAttachments: attach })
  await editor().fill('An ordinary image caption')
  const canvas = new OffscreenCanvas(8, 8)
  canvas.getContext('2d')!.fillRect(0, 0, 8, 8)
  const photo = new File([await canvas.convertToBlob()], 'ordinary.png', { type: 'image/png' })
  const input = host.querySelector<HTMLInputElement>('input[type=file][multiple]:not([accept])')!
  const transfer = new DataTransfer()
  transfer.items.add(photo)
  input.files = transfer.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await until('the normal composer shows a pending image', () => host.querySelectorAll('[data-slot="composer-attachment"]').length === 1)
  await submit().click()
  await until('the regular attachment is sent once', () => attach.mock.calls.length === 1)
  const [files, options] = attach.mock.calls[0]!
  expect(files).toHaveLength(1)
  expect(files[0]).toMatchObject({ name: 'ordinary.png', type: 'image/png' })
  expect(options).toMatchObject({ isWhisper: false, toUserIds: [], caption: 'An ordinary image caption' })
  expect(options).not.toHaveProperty('isSticker')
  expect(stage).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('does not enqueue a group file when reading the selected sticker is refused', async () => {
  stage.mockRejectedValueOnce(new Error('permission denied'))
  mount({ chatId: 'denied-group', isGroupChat: true, currentUserId: 'owner', personalStickerShelf: true, onSendAttachments: attach })
  await trigger().click(); await favorites().click(); await dialog().getByRole('button', { name: 'Send Party cat' }).click()
  await expect.element(dialog().getByRole('alert')).toBeVisible()
  expect(attach).not.toHaveBeenCalled(); expect(picked).not.toHaveBeenCalled()
})

it('closes on escape and when an open composer changes destination or becomes disabled', async () => {
  mount()
  await trigger().click()
  await expect.element(dialog()).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await until('escape closes the panel', () => dialog().elements().length === 0)
  await trigger().click()
  await expect.element(dialog()).toBeVisible()
  mount({ chatId: 'another-chat' })
  await until('conversation switch closes the panel', () => dialog().elements().length === 0)
  await trigger().click()
  await expect.element(dialog()).toBeVisible()
  mount({ chatId: 'another-chat', disabled: true })
  await until('disabled composer loses panel', () => dialog().elements().length === 0)
  await expect.element(trigger()).toBeDisabled()
  expect(send).not.toHaveBeenCalled()
})

it('drops a private shelf on account change and never offers it without a signed-in account', async () => {
  mount({ onSendAttachments: attach, personalStickerShelf: true })
  await trigger().click()
  await expect.element(dialog().getByRole('tab', { name: 'Favorites' })).toBeVisible()
  mount({ onSendAttachments: attach, personalStickerShelf: true, currentUserId: null })
  await until('switching account unmounts the picker', () => dialog().elements().length === 0)
  await trigger().click()
  await expect.element(dialog()).toBeVisible()
  expect(dialog().getByRole('tab', { name: 'Favorites' }).elements()).toHaveLength(0)
  expect(attach).not.toHaveBeenCalled()
})

it.each(['whisper', 'thread'] as const)('does not deliver if %s changes during readiness', async change => {
  let resume!: () => void
  const gate = new Promise<void>(r => { resume = r })
  const beforeSend = vi.fn(() => gate)
  const opts = { chatId: 'same', isGroupChat: true, currentUserId: 'owner', personalStickerShelf: true, beforeSend, onSendAttachments: attach }
  mount(opts); await trigger().click(); await favorites().click(); await dialog().getByRole('button', { name: 'Send Party cat' }).click()
  await until('waiting on conversation readiness', () => !!beforeSend.mock.calls.length)
  mount({ ...opts, ...(change === 'thread' ? { threadRootId: 'next' } : { whisperTarget: { userId: 'new-peer', displayName: 'New' } }) })
  await until('previous picker gone', () => !dialog().elements().length); resume()
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  expect(attach).not.toHaveBeenCalled()
})

it('opens from the phone attachment panel without adding a permanent toolbar button, and respects native back', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  mount({ chatId: 'expression-phone', onSendAttachments: attach })
  await page.getByTestId('chat-composer-attach-menu').click()
  expect(trigger().elements()).toHaveLength(0)
  await page.getByTestId('chat-composer-attach-expressions').click()
  await expect.element(dialog()).toBeVisible()
  pressBack()
  await until('native back closes only the picker', () => dialog().elements().length === 0)
  expect(send).not.toHaveBeenCalled()
  expect(attach).not.toHaveBeenCalled()
})

it('finds precise Emoji aliases in the phone group composer but only stages a Unicode draft', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  mount({ chatId: 'expression-phone-alias', isGroupChat: true, onSendAttachments: attach })
  await page.getByTestId('chat-composer-attach-menu').click()
  await page.getByTestId('chat-composer-attach-expressions').click()
  await expect.element(dialog()).toBeVisible()
  const search = dialog().getByRole('searchbox')
  const buttons = dialog().getByRole('toolbar', { name: 'Emoji', exact: true }).getByRole('button')
  for (const [alias, expected] of [['通过', '✅'], ['不通过', '❌'], ['松一口气', '😅']]) {
    await search.fill(alias)
    await until('only the intended Emoji matches', () => {
      const options = buttons.elements()
      return options.length === 1 && options[0]?.textContent?.trim() === expected
    })
  }
  await buttons.first().click()
  await until('Emoji is only in the editor', () => editor().element().textContent === '😅')
  expect(send).not.toHaveBeenCalled()
  expect(attach).not.toHaveBeenCalled()
})

it('uses the full Chinese label for the phone sheet and screen-reader search', async () => {
  await page.viewport(390, 844)
  setLocalePreference('zh-CN')
  document.documentElement.setAttribute('data-phone-shell', '')
  mount({ onSendAttachments: attach, personalStickerShelf: true })
  await page.getByTestId('chat-composer-attach-menu').click()
  await page.getByTestId('chat-composer-attach-expressions').click()
  const sheet = page.getByRole('dialog', { name: '表情与表情包', exact: true })
  await expect.element(sheet).toBeVisible()
  const emoji = sheet.getByRole('tab', { name: '表情', exact: true })
  await expect.element(emoji).toHaveAttribute('aria-selected', 'true')
  expect(sheet.getByRole('searchbox').elements()).toHaveLength(0)
  await sheet.getByRole('tab', { name: '收藏', exact: true }).click()
  await expect.element(sheet.getByRole('searchbox', { name: '搜索表情包', exact: true })).toBeVisible()
})
