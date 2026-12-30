import { act, useCallback, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import type { ChatMessageComposerProps } from '@/components/chat/chatComposerModels'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { ChatStoreProvider, useChatStore, useDraftAttachmentsStore } from '@/store/chatContext'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

// `compression.wait` holds every smaller copy back, as a slow phone does.
const compression = vi.hoisted(() => ({ wait: undefined as Promise<void> | undefined }))
vi.mock('@/lib/files/compressImage', async original => {
  const actual = await original<typeof import('@/lib/files/compressImage')>()
  return { ...actual, compressImage: async (file: File) => { const wait = compression.wait; const copy = await actual.compressImage(file); await wait; return copy } }
})
const holdCompression = () => { let release = () => {}; compression.wait = new Promise<void>(resolve => { release = resolve }); return () => release() }

type Sent = NonNullable<ChatMessageComposerProps['onSendAttachments']>
let harness: ReturnType<typeof createReactHarness>
let openChat: (chatId: string) => Promise<void>
afterEach(() => {
  compression.wait = undefined
  onDraftWrite = undefined
  harness.cleanup()
  document.documentElement.removeAttribute('data-phone-shell')
  document.documentElement.removeAttribute('style')
})

// Runs once, right after the draft's next write to the store and before React has drawn it.
let onDraftWrite: (() => void) | undefined

/** The app's own draft slots, so a draft is left in one chat and found again there. Its setters are one for all chats, as in the app. */
function Drafts({ chatId, onSendAttachments }: { chatId: string; onSendAttachments: Sent }) {
  const provided = useChatStore(), [store] = useState(provided), attachments = useDraftAttachmentsStore()
  const write = attachments.setDraftAttachments
  const setDraftAttachments = useCallback<typeof write>((id, next) => {
    write(id, next)
    const then = onDraftWrite
    onDraftWrite = undefined
    then?.()
  }, [write])
  return <ChatStoreProvider value={{ ...store, ...attachments, setDraftAttachments }}>
    <ChatBottomDock reserve={false}><ChatMessageComposer chatId={chatId} isGroupChat onSend={vi.fn(async () => {})} onSendAttachments={onSendAttachments} /></ChatBottomDock>
  </ChatStoreProvider>
}

async function mount({ locale = 'zh-CN' as 'zh-CN' | 'en-US', scale = 1 } = {}) {
  await page.viewport(375, 812)
  setLocalePreference(locale)
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  const send = vi.fn<Sent>(async () => {})
  openChat = chatId => renderWithAppProviders(harness, <LocalizationProvider><ImagePreviewProvider><PhoneViewportShell mobile>
    <Drafts chatId={chatId} onSendAttachments={send} />
  </PhoneViewportShell></ImagePreviewProvider></LocalizationProvider>)
  await openChat('photos')
  await until('the composer', () => !!harness.container.querySelector('[contenteditable]'))
  return send
}

async function photo(name: string) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 2400, height: 1800 })
  const context = canvas.getContext('2d')!
  const noise = context.createImageData(2400, 1800)
  for (let i = 0; i < noise.data.length; i += 4) noise.data.set([(i * 7919) % 251, (i * 104729) % 241, 200, 255], i)
  context.putImageData(noise, 0, 0)
  return new File([await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'))], name, { type: 'image/png' })
}

const tiles = () => [...harness.container.querySelectorAll<HTMLElement>('[data-slot="composer-attachment"]')]
const names = () => tiles().map(tile => tile.getAttribute('title')!.match(/[\w-]+\.(?:png|jpg|heic)/)![0])
async function pick(...files: File[]) {
  const input = harness.container.querySelector<HTMLInputElement>('input[type="file"][accept="image/*,video/*"][multiple]')!
  const transfer = new DataTransfer()
  for (const file of files) transfer.items.add(file)
  const before = tiles().length
  await act(async () => { input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true })) })
  await until('the picked photos', () => tiles().length === before + files.length)
}
const original = () => page.getByTestId('image-preview-original')
const viewer = () => document.querySelector('.pswp')
async function openPhoto(index: number) {
  await act(async () => tiles()[index].click())
  await expect.element(original()).toBeVisible()
  await waitForEntranceSettled(viewer()!)
}
async function closePhoto() {
  // PhotoSwipe takes no close while the picture is still opening.
  await vi.waitFor(() => { document.querySelector<HTMLElement>('[data-testid="image-preview-close"]')?.click(); expect(viewer()).toBeNull() }, { timeout: 10000, interval: 100 })
}
const isChosen = () => original().element().getAttribute('aria-checked') === 'true'
const send = () => page.getByRole('button', { name: '发送消息', exact: true }).click()

it('each photo is set to Original in the opened photo, one at a time, and sent that way', async () => {
  const sent = await mount()
  const first = await photo('first.png'), second = await photo('second.png')
  await pick(first, second)
  await until('both go compressed', () => names().join() === 'first.jpg,second.jpg')
  // Nothing of the choice is left in the composer.
  expect(harness.container.querySelector('[data-slot="composer"] [role="checkbox"]')).toBeNull()
  expect(harness.container.querySelector('[data-slot="composer"]')!.textContent).not.toContain('原图')
  await openPhoto(0)
  expect(isChosen()).toBe(false)
  await original().click()
  expect(isChosen()).toBe(true)
  await closePhoto()
  expect(names()).toEqual(['first.png', 'second.jpg'])
  await openPhoto(1)
  expect(isChosen()).toBe(false)
  await closePhoto()
  await openPhoto(0)
  expect(isChosen()).toBe(true)
  await closePhoto()
  await send()
  await until('both are sent', () => sent.mock.calls.length === 1)
  const [whole, copy] = sent.mock.calls[0][0]
  expect([whole.name, whole.size]).toEqual(['first.png', first.size])
  expect(copy.name).toBe('second.jpg')
  expect(copy.size).toBeLessThan(second.size)
})

it('a choice made before the smaller copies are ready stays, and changes back', async () => {
  await mount()
  const ready = holdCompression()
  await pick(await photo('first.png'), await photo('second.png'))
  await openPhoto(0)
  await original().click()
  await closePhoto()
  ready()
  await until('only the other one is compressed', () => names().join() === 'first.png,second.jpg')
  await openPhoto(0)
  expect(isChosen()).toBe(true)
  await original().click()
  expect(isChosen()).toBe(false)
  await closePhoto()
  // Its smaller copy is made again, which outlasts the viewer closing on a slow machine.
  await until('it is compressed again', () => names().join() === 'first.jpg,second.jpg')
})

it('a draft sent before its copies are ready is sent at once, and still goes compressed, but for the photo set to Original', async () => {
  const sent = await mount()
  const ready = holdCompression()
  const first = await photo('first.png'), second = await photo('second.png')
  await pick(first, second)
  await openPhoto(0)
  await original().click()
  await closePhoto()
  await send()
  await until('it is sent', () => sent.mock.calls.length === 1)
  expect(tiles()).toEqual([])
  const [files, options] = sent.mock.calls[0]
  expect(files).toEqual([first, second])
  expect([...options!.smaller!.keys()]).toEqual([second])
  ready()
  const copy = await options!.smaller!.get(second)!()
  expect(copy.name).toBe('second.jpg')
  expect(copy.size).toBeLessThan(second.size)
})

it('an edited photo keeps its choice', async () => {
  await mount()
  await pick(await photo('first.png'), await photo('second.png'))
  await until('both go compressed', () => names().join() === 'first.jpg,second.jpg')
  const edit = async (index: number, choose: boolean) => {
    await openPhoto(index)
    if (choose) await original().click()
    await page.getByTestId('image-preview-edit').click()
    await until('the editor', () => !!document.querySelector('.ia-plane canvas[aria-label]'))
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await until('the edited photo is back in the draft', () => !viewer() && names()[index].includes('annotated'))
  }
  await edit(0, true)
  await edit(1, false)
  await until('the edited copy', () => names().join() === 'first-annotated.png,second-annotated.jpg')
  await openPhoto(0)
  expect(isChosen()).toBe(true)
  await closePhoto()
})

it('a choice tapped while the draft is being written stays, and the photo still opens to edit', async () => {
  await mount()
  const ready = holdCompression()
  await pick(await photo('first.png'))
  await openPhoto(0)
  let tapped = false
  // The smaller copy arriving is written to the store a moment later; the tap lands between that write and its drawing.
  onDraftWrite = () => { original().element().dispatchEvent(new MouseEvent('click', { bubbles: true })); tapped = true }
  ready()
  await until('the tap as the draft is written', () => tapped)
  await until('the photo goes as the original', () => names().join() === 'first.png')
  expect(isChosen()).toBe(true)
  await page.getByTestId('image-preview-edit').click()
  await until('the editor', () => !!document.querySelector('.ia-plane canvas[aria-label], .ia-editor [role="alert"]'))
  expect(document.querySelector('.ia-editor [role="alert"]')).toBeNull()
})

it('a photo left in another chat keeps its choice, and its copy is ready on coming back', async () => {
  await mount()
  const ready = holdCompression()
  await pick(await photo('first.png'), await photo('second.png'))
  await openPhoto(0)
  await original().click()
  await closePhoto()
  await openChat('elsewhere')
  await until('the other chat has no photos', () => tiles().length === 0)
  ready()
  await openChat('photos')
  await until('the draft is back', () => names().join() === 'first.png,second.jpg')
  await openPhoto(0)
  expect(isChosen()).toBe(true)
  await closePhoto()
  // The one that goes compressed still opens by its own pixels: set to Original only now and then edited, none are lost.
  await openPhoto(1)
  await until('the whole photo', () => document.querySelector<HTMLImageElement>('.pswp img')?.naturalWidth === 2400)
  await closePhoto()
})

it('a photo this page cannot draw opens by its copy and changes both ways', async () => {
  await mount()
  await pick(new File([await photo('first.png')], 'first.heic', { type: 'image/heic' }))
  await until('it goes compressed', () => names().join() === 'first.jpg')
  for (const name of ['first.heic', 'first.jpg']) {
    await openPhoto(0)
    expect(isChosen()).toBe(name === 'first.jpg')
    await original().click()
    await closePhoto()
    expect(names()).toEqual([name])
  }
})

it.each([{ locale: 'zh-CN', scale: 1 }, { locale: 'zh-CN', scale: 1.25 }, { locale: 'en-US', scale: 1.25 }] as const)(
  'the choice fits under the opened photo in $locale at $scale×, with room for a finger', async ({ locale, scale }) => {
    await mount({ locale, scale })
    await pick(await photo('first.png'))
    await openPhoto(0)
    const key = original().element(), box = key.getBoundingClientRect()
    expect(key.textContent).toBe(locale === 'zh-CN' ? '原图' : 'Original')
    expect(key.scrollWidth).toBeLessThanOrEqual(key.clientWidth)
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.left + box.width / 2).toBeCloseTo(375 / 2, 0)
    expect(box.bottom).toBeLessThanOrEqual(812 - 16)
    // A slow read is said above it, not under it.
    const status = Object.assign(document.createElement('div'), { className: 'gg-image-viewer__read', textContent: '…' })
    key.before(status)
    expect(status.getBoundingClientRect().bottom).toBeLessThanOrEqual(box.top)
    status.remove()
    await closePhoto()
  })
