import { act, useState, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatComposer, type ComposerAttachment, MessageProvider } from '@gugu/session-ui/react/components'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { registerImageViewerHost, type ImageViewerRequest } from '@/lib/imageViewer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { PhoneComposerControl, PhoneComposerControlRow } from '@/mobile/composer/PhoneComposerControls'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  harness?.cleanup()
  document.documentElement.removeAttribute('data-phone-shell')
  document.documentElement.removeAttribute('data-theme')
})
const keyboard = (visible: boolean) => window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible }))
const row = () => harness!.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!
const editor = () => harness!.container.querySelector<HTMLElement>('[contenteditable]')!
const tiles = () => harness!.container.querySelectorAll('[data-slot="composer-attachment"]')
const menu = <PhoneComposerControlRow><PhoneComposerControl label="工作" testId="attachment-draft-work" onClick={() => {}} /></PhoneComposerControlRow>

async function checkMenu({ draft = false, editing = false }: { draft?: boolean; editing?: boolean } = {}) {
  await vi.waitFor(() => {
    const current = row()
    expect(current).not.toBeNull()
    expect(current.hasAttribute('data-editing')).toBe(editing)
    expect(current.hidden).toBe(draft || editing)
    expect(current.getBoundingClientRect().height > 0).toBe(!(draft || editing))
  }, { timeout: 5000 })
}

async function mount(children: ReactNode) {
  await page.viewport(390, 844)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = 'dark'
  document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><PhoneViewportShell mobile>
    <ChatBottomDock reserve={false}>{children}</ChatBottomDock>
  </PhoneViewportShell></LocalizationProvider>)
  await vi.waitFor(() => expect(editor()).not.toBeNull())
  keyboard(false)
}

async function pick(kind: 'file' | 'photo', names: string[]) {
  const picker = harness!.container.querySelector<HTMLInputElement>(kind === 'photo'
    ? 'input[type="file"][accept="image/*"][multiple]'
    : 'input[type="file"][multiple]:not([accept])')!
  expect(picker).not.toBeNull()
  const transfer = new DataTransfer()
  for (const name of names) transfer.items.add(kind === 'photo'
    ? new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMngAAAAASUVORK5CYII='), char => char.charCodeAt(0))], name, { type: 'image/png' })
    : new File([`Preview contents for ${name}`], name, { type: 'text/plain' }))
  await act(async () => {
    picker.files = transfer.files
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(() => expect(tiles()).toHaveLength(names.length))
}

async function removeFirst() {
  const remove = tiles()[0]!.querySelector<HTMLButtonElement>('[data-slot="composer-attachment-remove"]')!
  expect(remove).not.toBeNull()
  await act(async () => remove.click())
}

// An attachment remains draft content even after the keyboard closes.
it.each(['chat', 'creation-host'] as const)('%s: picked files hide the row until the last attachment is removed', async scope => {
  await mount(<div {...(scope === 'chat' ? { 'data-chat-composer': '' } : { className: 'gg-aw-create-host' })}>
    {menu}<ChatMessageComposer chatId={`attachment-draft-${scope}`} isGroupChat onSend={vi.fn(async () => {})} />
  </div>)
  expect(harness!.container.querySelector('[data-phone-attachment]')).not.toBeNull()
  await checkMenu()
  const input = editor(), blur = vi.fn(), end = vi.fn()
  input.focus()
  input.addEventListener('blur', blur); input.addEventListener('compositionend', end)
  await checkMenu()
  await pick('file', ['first.txt', 'second.txt'])
  await checkMenu({ draft: true })
  expect(input.textContent?.trim()).toBe('')
  expect(editor()).toBe(input); expect(document.activeElement).toBe(input)
  expect(blur).not.toHaveBeenCalled(); expect(end).not.toHaveBeenCalled()
  await removeFirst()
  await vi.waitFor(() => expect(tiles()).toHaveLength(1))
  await checkMenu({ draft: true })
  await removeFirst()
  await vi.waitFor(() => expect(tiles()).toHaveLength(0))
  await checkMenu()
  expect(editor()).toBe(input)
})

it('a photo-only draft hides the menu through the existing photo picker path', async () => {
  await mount(<div data-chat-composer="">{menu}<ChatMessageComposer chatId="attachment-photo" isGroupChat onSend={vi.fn(async () => {})} /></div>)
  await checkMenu()
  expect(editor().textContent).toBe('')
  await expect.element(page.getByTestId('chat-composer-attach-menu')).toBeVisible()
  await page.getByTestId('chat-composer-attach-menu').click()
  await expect.element(page.getByTestId('chat-composer-attach-photos')).toBeVisible()
  await pick('photo', ['test.png'])
  await checkMenu({ draft: true })
  expect(editor().textContent?.trim()).toBe('')
})

it('opens the selected draft file and leaves both attachments queued after closing', async () => {
  const send = vi.fn(async () => {})
  await mount(<ChatMessageComposer chatId="attachment-preview-text" isGroupChat onSend={send} />)
  await pick('file', ['first.txt', 'second.txt'])
  await act(async () => (tiles()[1] as HTMLElement).click())
  const preview = page.getByTestId('draft-attachment-preview')
  const panel = preview.getByTestId('message-file-preview-panel')
  await expect.element(panel.getByRole('heading', { name: 'second.txt' })).toBeVisible()
  await expect.element(panel.getByText('Preview contents for second.txt')).toBeVisible()
  await panel.getByRole('button', { name: '关闭' }).click()
  await expect.element(preview).not.toBeInTheDocument()
  expect(tiles()).toHaveLength(2)
  expect(send).not.toHaveBeenCalled()
})

it('opens the draft photo in the shared image viewer out of its chip, with the pixels the chip already shows', async () => {
  const view = vi.fn<(request: ImageViewerRequest) => void>()
  const unregister = registerImageViewerHost(view)
  try {
    await mount(<ChatMessageComposer chatId="attachment-preview-image" isGroupChat onSend={vi.fn(async () => {})} />)
    await pick('photo', ['picked.png'])
    const chip = tiles()[0] as HTMLElement
    await act(async () => chip.click())
    expect(view).toHaveBeenCalledOnce()
    const image = view.mock.calls[0]![0].items[0]!
    expect(image.alt).toBe('picked.png')
    // As a message's thumbnail opens (`openImageFromThumb`): from the drawn element, no second read of the bytes.
    expect(image.thumb).toBe(chip)
    expect(image.url).toBe(chip.querySelector('img')!.getAttribute('src'))
    expect(image.preview).toBeUndefined()
    const file = await (await fetch(image.url)).blob()
    expect(file.type).toBe('image/png')
    expect(file.size).toBeGreaterThan(0)
  } finally {
    unregister()
  }
})

async function cameraFixture() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 2400, height: 1800 })
  const context = canvas.getContext('2d')!
  const noise = context.createImageData(2400, 1800)
  for (let i = 0; i < noise.data.length; i += 4) noise.data.set([(i * 7919) % 251, (i * 104729) % 241, 200, 255], i)
  context.putImageData(noise, 0, 0)
  return new File([await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'))], 'camera.png', { type: 'image/png' })
}

// A photo goes compressed by default. One "Original" beside the draft's photos switches all of them; the attach panel has
// none, and a tile carries only its remove ×.
it('Original stands beside the draft\'s photos, takes no extra row, and switches every photo', async () => {
  const view = vi.fn<(request: ImageViewerRequest) => void>()
  const unregister = registerImageViewerHost(view)
  try {
    await mount(<ChatMessageComposer chatId="attachment-quality-image" isGroupChat onSend={vi.fn(async () => {})} />)
    const photo = await cameraFixture()
    const picker = harness!.container.querySelector<HTMLInputElement>('input[type="file"][accept="image/*"][multiple]')!
    const choose = async (file: File) => act(async () => {
      const transfer = new DataTransfer()
      transfer.items.add(file)
      picker.files = transfer.files
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const open = async () => {
      await vi.waitFor(() => expect(harness!.container.querySelector('[data-phone-attachment]')).not.toBeNull())
      await act(async () => harness!.container.querySelector<HTMLButtonElement>('[data-phone-attachment]')!.click())
    }
    const original = page.getByTestId('chat-composer-original')
    const titles = () => [...tiles()].map(tile => tile.getAttribute('title'))
    await open()
    await expect.element(page.getByTestId('chat-composer-attach-photos')).toBeVisible()
    await expect.element(page.getByText('原图')).not.toBeInTheDocument()
    await choose(photo)
    await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.jpg')]), { timeout: 10000 })
    await expect.element(original).toHaveAttribute('aria-pressed', 'false')
    expect(original.element().getBoundingClientRect().top).toBe(tiles()[0]!.getBoundingClientRect().top)
    expect(original.element().getBoundingClientRect().height).toBe(tiles()[0]!.getBoundingClientRect().height)
    await original.click()
    await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.png')]))
    // A photo added later goes the way the draft is set.
    await choose(new File([photo], 'next-camera.png', { type: photo.type }))
    await vi.waitFor(() => expect(tiles()).toHaveLength(2))
    await original.click()
    await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.jpg'), expect.stringContaining('next-camera.jpg')]), { timeout: 10000 })
    await original.click()
    await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.png'), expect.stringContaining('next-camera.png')]))
    const chip = tiles()[1] as HTMLElement
    expect([...chip.querySelectorAll('button')].filter(button => button.getClientRects().length > 0).map(button => button.getAttribute('aria-label'))).toEqual(['移除 next-camera.png'])
    // An edited photo stays original.
    await act(async () => chip.click())
    const image = view.mock.calls[0]![0].items[view.mock.calls[0]![0].index ?? 0]!
    expect(image.alt).toBe('next-camera.png')
    await removeFirst()
    await act(async () => image.replace!(new File([photo], 'edited.png', { type: photo.type }), ''))
    await expect.element(original).toHaveAttribute('aria-pressed', 'true')
    expect(titles()).toEqual([expect.stringContaining('edited.png')])
    await removeFirst()
    await expect.element(original).not.toBeInTheDocument()
    // The choice ends with the draft.
    await choose(photo)
    await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.jpg')]), { timeout: 10000 })
    await expect.element(original).toHaveAttribute('aria-pressed', 'false')
  } finally {
    unregister()
  }
})

it('keeps Original in the signed group footer and switches both the current and later photos', async () => {
  await mount(<ChatMessageComposer chatId="signed-photo-quality" signedPhoneGroup isGroupChat onSend={vi.fn(async () => {})} />)
  await page.getByTestId('chat-composer-attach-menu').click()
  const original = page.getByTestId('chat-composer-attach-original')
  await expect.element(original).toHaveAttribute('aria-pressed', 'false')
  await original.click()
  await expect.element(original).toHaveAttribute('aria-pressed', 'true')
  const photo = await cameraFixture()
  const input = harness!.container.querySelector<HTMLInputElement>('input[type="file"][accept="image/*"][multiple]')!
  await act(async () => {
    const transfer = new DataTransfer()
    transfer.items.add(photo)
    transfer.items.add(new File([photo], 'next-camera.png', { type: photo.type }))
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const titles = () => [...tiles()].map(tile => tile.getAttribute('title'))
  await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.png'), expect.stringContaining('next-camera.png')]))
  await expect.element(page.getByTestId('chat-composer-original')).not.toBeInTheDocument()
  await original.click()
  await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.jpg'), expect.stringContaining('next-camera.jpg')]), { timeout: 10000 })
  await original.click()
  await vi.waitFor(() => expect(titles()).toEqual([expect.stringContaining('camera.png'), expect.stringContaining('next-camera.png')]))
  await removeFirst()
  await removeFirst()
  await expect.element(original).toHaveAttribute('aria-pressed', 'false')
})

// Sent to people, a pasted screenshot keeps its pixels: only photos go compressed (sendsCompressed).
it('a screenshot pasted into a chat joins the draft as it is', async () => {
  await mount(<ChatMessageComposer chatId="attachment-pasted-image" isGroupChat onSend={vi.fn(async () => {})} />)
  const canvas = Object.assign(document.createElement('canvas'), { width: 2400, height: 1800 })
  const context = canvas.getContext('2d')!
  const noise = context.createImageData(2400, 1800)
  let seed = 2463534242
  for (let i = 0; i < noise.data.length; i += 1) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; noise.data[i] = i % 4 === 3 ? 255 : seed & 255 }
  context.putImageData(noise, 0, 0)
  const shot = new File([await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'))], 'screenshot.png', { type: 'image/png' })
  const transfer = new DataTransfer()
  transfer.items.add(shot)
  await act(async () => { editor().dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })) })
  await vi.waitFor(() => expect(tiles()[0]?.getAttribute('title')).toContain('screenshot.png'))
  // A photo picked after it is compressed; by the time its JPEG is in, the paste would have been too.
  const photos = new DataTransfer()
  photos.items.add(new File([shot], 'camera.png', { type: 'image/png' }))
  const picker = harness!.container.querySelector<HTMLInputElement>('input[type="file"][accept="image/*"][multiple]')!
  await act(async () => { picker.files = photos.files; picker.dispatchEvent(new Event('change', { bubbles: true })) })
  await vi.waitFor(() => expect(tiles()[1]?.getAttribute('title')).toContain('camera.jpg'), { timeout: 10000 })
  expect(tiles()[0]!.getAttribute('title')).toContain('screenshot.png')
})

it('an edited draft image takes the original\'s place, and its marker notes join the draft text', async () => {
  const view = vi.fn<(request: ImageViewerRequest) => void>()
  const unregister = registerImageViewerHost(view)
  try {
    await mount(<ChatMessageComposer chatId="attachment-edit-image" isGroupChat onSend={vi.fn(async () => {})} />)
    await pick('photo', ['first.png', 'second.png'])
    await act(async () => (tiles()[0] as HTMLElement).click())
    const image = view.mock.calls[0]![0].items[0]!
    const edited = new File([await (await fetch(image.url)).blob()], 'first-annotated.png', { type: 'image/png' })
    await act(async () => image.replace!(edited, '① 这里'))
    await vi.waitFor(() => expect([...tiles()].map(tile => tile.getAttribute('title'))).toEqual([expect.stringContaining('first-annotated.png'), expect.stringContaining('second.png')]))
    expect(editor().textContent).toContain('① 这里')
  } finally {
    unregister()
  }
})

it('removing the final attachment keeps the menu hidden for text and keyboard editing hides the whole row', async () => {
  await mount(<div data-chat-composer="">{menu}<ChatMessageComposer chatId="attachment-and-text" isGroupChat onSend={vi.fn(async () => {})} /></div>)
  await pick('file', ['keep.txt'])
  await checkMenu({ draft: true })
  const input = editor() as HTMLElement & { editor: { commands: { setContent(html: string): void; clearContent(emit: boolean): void } } }
  await act(async () => input.editor.commands.setContent('<p>仍有文字</p>'))
  await removeFirst()
  await vi.waitFor(() => expect(tiles()).toHaveLength(0))
  await checkMenu({ draft: true })
  input.focus(); keyboard(true)
  await checkMenu({ draft: true, editing: true })
  await act(async () => input.editor.commands.clearContent(true))
  await checkMenu({ editing: true })
  keyboard(false)
  await checkMenu()
  expect(document.activeElement).toBe(input)
})

function PendingAttachment({ state }: { state: ComposerAttachment['state'] }) {
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([{ id: 'pending-file', name: 'pending.bin', kind: 'file', state, cancelable: true }])
  return <SessionUiTheme theme="dark"><MessageProvider locale="zh-CN" translate={translateSessionMessage}>
    <ChatComposer mobile renderPhoneHeader={() => menu} attachments={attachments} onAttachmentsChange={setAttachments}
      inputHeader={<span data-testid="selected-skill-label">代码检查</span>} onSubmit={vi.fn()} />
  </MessageProvider></SessionUiTheme>
}

it.each(['uploading', 'done', 'error'] as const)('%s attachment previews hide the nested menu; a skill label alone does not', async state => {
  await mount(<PendingAttachment state={state} />)
  await vi.waitFor(() => expect(tiles()[0]?.getAttribute('data-state')).toBe(state))
  await checkMenu({ draft: true })
  expect(editor().textContent?.trim()).toBe('')
  await removeFirst()
  await vi.waitFor(() => expect(tiles()).toHaveLength(0))
  expect(harness!.container.querySelector('[data-testid="selected-skill-label"]')).not.toBeNull()
  await checkMenu()
})
