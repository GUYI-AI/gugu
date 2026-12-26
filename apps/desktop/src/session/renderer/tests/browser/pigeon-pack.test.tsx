import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/i18n/registerMessagingCatalog'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocalizationProvider } from '@/i18n'
import { applyLocalePreference } from '@/i18n/runtime'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { pigeonPackItems } from '@/components/chat/sticker-library/pigeonPack'
import type { ChatMessageComposerProps } from '@/components/chat/chatComposerModels'
import { TooltipProvider } from '@/components/ui/Tooltip'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ChatStoreProvider } from '@/store/chatContext'
import { chatStore, displayIdentity } from '../../../../../../../tests/support/testHarness'

const label = 'Gugu stickers'
const item = pigeonPackItems[0]!
const fileLabel = 'Send ' + item.name
const picker = () => page.getByRole('dialog', { name: 'Emoji & stickers' })

let mounted: ReturnType<typeof mount> | undefined
function mount({ whisperTo, ...props }: Pick<ChatMessageComposerProps, 'onSendAttachments' | 'beforeSend'> & { whisperTo?: string } = {}) {
  const holder = document.body.appendChild(document.createElement('div')), root = createRoot(holder)
  holder.style.cssText = 'position:absolute;bottom:16px;width:min(720px,100%)'
  const store = chatStore(whisperTo ? { draftWhispers: { 'pigeon-fixture': whisperTo }, identitiesById: { [whisperTo]: displayIdentity(whisperTo, { display_name: 'Synthetic peer' }) } } : {})
  const draw = (chatId = 'pigeon-fixture') => root.render(<LocalizationProvider><TooltipProvider><ChatStoreProvider value={store}>
    <ChatMessageComposer chatId={chatId} currentUserId="pigeon-test-user" isGroupChat onSend={async () => {}} {...props} />
  </ChatStoreProvider></TooltipProvider></LocalizationProvider>)
  draw()
  return { draw, close: () => { root.unmount(); holder.remove() } }
}
beforeEach(async () => {
  await page.viewport(1280, 900)
  applyLocalePreference('en-US', false)
})
afterEach(() => {
  mounted?.close()
  mounted = undefined
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('data-phone-shell')
})
async function open() {
  await page.getByTestId('chat-composer-expressions').click()
  await expect.element(picker()).toBeVisible()
}

it('offers the ordered, virtualized local pack without Favorites and sends exact image bytes with the sticker marker by keyboard', async () => {
  const send = vi.fn<NonNullable<ChatMessageComposerProps['onSendAttachments']>>(async () => 'queued-image')
  const original = await (await fetch(item.picture!)).arrayBuffer()
  mounted = mount({ onSendAttachments: send, whisperTo: 'pigeon-peer' })
  await open()
  expect(picker().getByRole('tab').elements().map(tab => tab.getAttribute('aria-label'))).toEqual(['Emoji', label])
  expect(picker().getByRole('searchbox').elements()).toHaveLength(0)
  const emojiTab = picker().getByRole('tab', { name: 'Emoji', exact: true })
  const packTab = picker().getByRole('tab', { name: label })
  expect(packTab.element().querySelector('img')).toBeNull()
  expect(packTab.element().querySelector('svg')).not.toBeNull()
  ;(emojiTab.element() as HTMLButtonElement).focus()
  await userEvent.keyboard('{ArrowRight}')
  await expect.element(packTab).toHaveFocus()
  await expect.element(emojiTab).toHaveAttribute('aria-selected', 'true')
  await userEvent.keyboard('{Enter}')
  await expect.element(packTab).toHaveAttribute('aria-selected', 'true')
  const ids = pigeonPackItems.map(sticker => Number(sticker.id))
  expect(ids).toEqual([...ids].sort((a, b) => a - b))
  const toolbar = picker().getByRole('toolbar', { name: label })
  const first = toolbar.getByRole('button', { name: fileLabel, exact: true })
  await expect.element(first).toBeVisible()
  const rendered = () => toolbar.getByRole('button').elements()
  expect(rendered().length).toBeLessThan(pigeonPackItems.length)
  expect(rendered().slice(0, 5).map(button => button.getAttribute('title'))).toEqual(pigeonPackItems.slice(0, 5).map(sticker => sticker.name))
  expect(rendered().every(button => button.querySelector('img')?.getAttribute('src')?.includes('.webp'))).toBe(true)
  ;(first.element() as HTMLButtonElement).focus()
  await userEvent.keyboard('{End}')
  await expect.element(toolbar.getByRole('button', { name: 'Send ' + pigeonPackItems.at(-1)!.name, exact: true })).toHaveFocus()
  await userEvent.keyboard('{Home}')
  await expect.element(first).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await until('ordinary image queued once', () => send.mock.calls.length === 1)
  const [[file], options] = send.mock.calls[0]!
  expect(file!.name).toBe(item.name + '.png')
  expect(file!.type).toBe('image/png')
  expect(file!.size).toBe(original.byteLength)
  const hash = async (bytes: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  expect(await hash(await file!.arrayBuffer())).toEqual(await hash(original))
  expect(options).toEqual({ toUserIds: ['pigeon-peer'], isWhisper: true, replyToMessageId: undefined, isSticker: true })
  await expect.element(picker()).not.toBeInTheDocument()
}, 15_000)

it('shows the same tabbed picker with only the emoji tab without attachment permission', async () => {
  mounted = mount()
  await open()
  expect(picker().getByRole('tab').elements().map(tab => tab.getAttribute('aria-label'))).toEqual(['Emoji'])
  expect(picker().getByRole('searchbox').elements()).toHaveLength(0)
  await expect.element(picker().getByRole('heading', { name: 'All emoji' })).toBeVisible()
}, 15_000)

it.each([200, 404])('rejects invalid original response %i without staging, preserving the selected pack and allowing retry', async status => {
  const send = vi.fn(async () => 'not-expected')
  const fetchOriginal = globalThis.fetch.bind(globalThis)
  const fetchAsset = vi.fn(() => Promise.resolve(new Response('not a PNG', { status, headers: { 'content-type': 'image/png' } })))
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => url === item.picture ? fetchAsset() : fetchOriginal(url, options))
  mounted = mount({ onSendAttachments: send })
  await open()
  await picker().getByRole('tab', { name: label }).click()
  const first = picker().getByRole('button', { name: fileLabel, exact: true })
  await first.click()
  await expect.element(picker().getByRole('alert')).toHaveTextContent('Could not send this sticker.')
  await expect.element(first).toBeEnabled()
  expect(fetchAsset).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
}, 15_000)

it('cancels a pending built-in selection when the actual composer changes chats', async () => {
  const before = Promise.withResolvers<void>()
  const beforeSend = vi.fn(() => before.promise)
  const send = vi.fn(async () => 'not-expected')
  const assetFetch = vi.spyOn(globalThis, 'fetch')
  mounted = mount({ beforeSend, onSendAttachments: send })
  try {
    await open()
    await picker().getByRole('tab', { name: label }).click()
    await picker().getByRole('button', { name: fileLabel, exact: true }).click()
    await until('underlying composer guard reached', () => beforeSend.mock.calls.length === 1)
    mounted.draw('different-chat')
    await expect.element(picker()).not.toBeInTheDocument()
    before.resolve()
    await before.promise
    expect(assetFetch.mock.calls.some(([request]) => request === item.picture)).toBe(false)
    expect(send).not.toHaveBeenCalled()
  } finally { before.resolve() }
}, 15_000)
