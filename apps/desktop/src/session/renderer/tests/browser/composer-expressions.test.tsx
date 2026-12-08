import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatMessageComposer, type ChatMessageComposerProps } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { pressBack } from '@/components/ui/sheetStack'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

const loader = vi.hoisted(() => ({ gate: undefined as Promise<void> | undefined, entered: false, finished: false }))
vi.mock('@/lib/stickers/defaultPack', async importOriginal => {
  const pack = await importOriginal<typeof import('@/lib/stickers/defaultPack')>()
  return { ...pack, defaultStickerFile: async (id: string) => {
    loader.entered = true
    await loader.gate
    const file = await pack.defaultStickerFile(id)
    loader.finished = true
    return file
  } }
})

let root: Root
let host: HTMLDivElement
const send = vi.fn<ChatMessageComposerProps['onSend']>(async () => {})
const attach = vi.fn<NonNullable<ChatMessageComposerProps['onSendAttachments']>>(async () => {})
const trigger = () => page.getByTestId('chat-composer-expressions')
const editor = () => page.getByTestId('chat-composer')
const dialog = () => page.getByRole('dialog', { name: 'Emoji & stickers' })
const submit = () => page.getByRole('button', { name: 'Send message', exact: true })
function mount(props: Partial<ChatMessageComposerProps> = {}) {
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
  loader.gate = undefined; loader.entered = false; loader.finished = false
  vi.clearAllMocks()
})
afterEach(() => { root.unmount(); host.remove(); document.documentElement.removeAttribute('data-phone-shell') })

it('inserts a searched emoji at the caret; only submitting the draft sends it', async () => {
  mount()
  await editor().fill('A B')
  await userEvent.keyboard('{End}{ArrowLeft}{ArrowLeft}')
  await trigger().click()
  await expect.element(dialog()).toBeVisible()
  expect(dialog().getByRole('tab', { name: 'Stickers', exact: true }).elements()).toHaveLength(0)
  const search = dialog().getByRole('searchbox')
  await search.fill('love')
  await userEvent.keyboard('{ArrowDown}{Enter}')
  await until('emoji is inserted between the existing letters', () => editor().element().textContent === 'A❤️ B')
  expect(send).not.toHaveBeenCalled()
  await submit().click()
  await until('draft is sent', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][0]).toBe('A❤️ B')
})

it('stages the bundled sticker in the addressed draft; it is not uploaded on pick', async () => {
  mount({ chatId: 'expression-sticker-test', isGroupChat: true, onSendAttachments: attach,
    whisperTarget: { userId: 'peer', displayName: 'Peer' } })
  await editor().fill('For you')
  await trigger().click()
  await dialog().getByRole('tab', { name: 'Stickers', exact: true }).click()
  const first = dialog().getByRole('toolbar', { name: 'Stickers' }).getByRole('button').first()
  await first.click()
  await until('attachment is staged', () => !!host.querySelector('[data-inline-image-id]'))
  expect(attach).not.toHaveBeenCalled()
  await submit().click()
  await until('explicit send uses existing attachment route', () => attach.mock.calls.length === 1)
  const [files, delivery] = attach.mock.calls[0]
  expect(files).toHaveLength(1)
  expect(files[0].type).toBe('image/png')
  expect(files[0].size).toBeGreaterThan(0)
  expect(delivery).toMatchObject({ caption: 'For you', isWhisper: true, toUserIds: ['peer'] })
  expect(send).not.toHaveBeenCalled()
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
  await expect.element(dialog().getByRole('tab', { name: 'My stickers' })).toBeVisible()
  mount({ onSendAttachments: attach, personalStickerShelf: true, currentUserId: null })
  await until('switching account unmounts the picker', () => dialog().elements().length === 0)
  await trigger().click()
  await expect.element(dialog()).toBeVisible()
  expect(dialog().getByRole('tab', { name: 'My stickers' }).elements()).toHaveLength(0)
  expect(attach).not.toHaveBeenCalled()
})

it.each(['whisper', 'thread'] as const)('discards a sticker read in flight when %s changes within one chat', async change => {
  let resume!: () => void
  loader.gate = new Promise(resolve => { resume = resolve })
  const props = { chatId: 'same-chat', isGroupChat: true, onSendAttachments: attach }
  mount(props)
  await trigger().click()
  expect(dialog().getByRole('tab', { name: 'My stickers' }).elements()).toHaveLength(0) // Local-only host by default.
  await dialog().getByRole('tab', { name: 'Stickers', exact: true }).click()
  await dialog().getByRole('toolbar', { name: 'Stickers' }).getByRole('button').first().click()
  await until('loading the image', () => loader.entered)
  mount({ ...props, ...(change === 'whisper'
    ? { whisperTarget: { userId: 'another-recipient', displayName: 'Private' } } : { threadRootId: 'another-thread' }) })
  await until('new audience closes the picker', () => dialog().elements().length === 0)
  resume()
  await until('old read finishes', () => loader.finished)
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(host.querySelector('[data-inline-image-id]')).toBeNull()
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
