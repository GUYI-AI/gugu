import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatComposer, MessageProvider, type ComposerAttachment, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(() => { root?.unmount(); host?.remove(); document.documentElement.removeAttribute('data-theme') })
const image = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><path fill="#368" d="M0 0h80v80H0z"/></svg>')
const photos = (): ComposerAttachment[] => Array.from({ length: 7 }, (_, index) => ({ id: `photo-${index}`, name: `photo-${index}.svg`, kind: 'image', previewUrl: image, state: 'done' }))

async function mount(width: number, theme: string, newChat = true) {
  await page.viewport(width, 844)
  document.documentElement.dataset.theme = theme
  host = document.body.appendChild(document.createElement('div'))
  host.dataset.phoneShell = ''
  host.style.cssText = 'position:fixed;bottom:24px;left:12px;right:12px'
  root = createRoot(host)
  const api = createRef<PromptEditorRef>()
  const change = vi.fn()
  const render = async (attachments: ComposerAttachment[]) => {
    await act(async () => root!.render(<MessageProvider locale="zh-CN" translate={translateSessionMessage}>
      <ChatComposer mobile editorApiRef={api} onSubmit={vi.fn()} attachments={attachments} onAttachmentsChange={change}
        phoneChatActions={newChat ? { expressions: <span />, attachment: <span /> } : undefined} />
    </MessageProvider>))
  }
  await render(photos())
  await until('real phone editor', () => !!api.current && !!host!.querySelector('[contenteditable]'))
  return { api, render, change, strip: () => host!.querySelector<HTMLElement>('[data-slot="composer-attachments"]')! }
}

it.each([
  { width: 347, theme: 'light' }, { width: 347, theme: 'dark' },
  { width: 390, theme: 'light' }, { width: 390, theme: 'dark' },
])('keeps ready photos 56px, scrollable and removable at $width/$theme', async ({ width, theme }) => {
  const { api, render, change, strip } = await mount(width, theme)
  const editor = host!.querySelector<HTMLElement>('[contenteditable]')!
  await act(async () => api.current!.setText('保留这句草稿'))
  editor.focus()
  const selection = window.getSelection()!
  await until('setText focus reaches the end of the new draft', () => selection.anchorOffset === 6)
  const range = document.createRange()
  range.setStart(selection.anchorNode!, 3); range.collapse(true)
  selection.removeAllRanges(); selection.addRange(range)
  const before = { node: selection.anchorNode, offset: selection.anchorOffset }
  const pending = photos(); pending[6] = { ...pending[6], state: 'uploading', cancelable: true }
  await render(pending)
  expect(strip().hasAttribute('data-ready-photos')).toBe(false)
  // Resolve the pending state so the mount animation can't stand in for the new entrance.
  const chips = [...strip().querySelectorAll<HTMLElement>('[data-slot="composer-attachment"]')]
  expect(chips[6].getAnimations()).toEqual([])
  // Capture the real animation at the ready commit: it may be over by the time act returns.
  const pops: Animation[] = []
  const observer = new MutationObserver(() => pops.push(...chips[6].getAnimations()))
  observer.observe(strip(), { attributes: true, attributeFilter: ['data-ready-photos'] })
  try { await render(photos()) } finally { observer.disconnect() }
  expect(strip().hasAttribute('data-ready-photos')).toBe(true)
  expect(getComputedStyle(host!.querySelector('[data-slot="composer-bar"]')!).borderRadius).toBe('20px')
  expect(host!.querySelector('[contenteditable]')).toBe(editor)
  expect(document.activeElement).toBe(editor)
  expect(selection.anchorNode).toBe(before.node)
  expect(selection.anchorOffset).toBe(before.offset)
  expect(pops.map(pop => pop.effect!.getTiming().duration), 'a photo pops in over the signed 180ms').toEqual([180])
  await waitForEntranceSettled(host!, { subtree: true })
  expect(chips.map(chip => chip.getBoundingClientRect().width)).toEqual(Array(7).fill(56))
  expect(chips.map(chip => chip.getBoundingClientRect().height)).toEqual(Array(7).fill(56))
  expect(chips.every(chip => chip.getBoundingClientRect().top === chips[0].getBoundingClientRect().top)).toBe(true)
  expect(strip().getBoundingClientRect().height).toBe(64)
  expect(chips[0].getBoundingClientRect().left).toBe(strip().getBoundingClientRect().left + 8)
  expect(strip().scrollWidth).toBeGreaterThan(strip().clientWidth)
  const inputTop = host!.querySelector('[data-slot="composer-input"]')!.getBoundingClientRect().top
  strip().scrollLeft = strip().scrollWidth
  await until('last photo fully visible', () => chips[6].getBoundingClientRect().right <= strip().getBoundingClientRect().right)
  expect(host!.querySelector('[data-slot="composer-input"]')!.getBoundingClientRect().top).toBe(inputTop)
  const remove = chips[6].querySelector<HTMLButtonElement>('[data-slot="composer-attachment-remove"]')!
  expect(remove.getBoundingClientRect().width).toBe(20)
  expect(remove.getBoundingClientRect().height).toBe(20)
  expect(remove.getBoundingClientRect().top - chips[6].getBoundingClientRect().top).toBe(4)
  expect(chips[6].getBoundingClientRect().right - remove.getBoundingClientRect().right).toBe(4)
  expect(getComputedStyle(remove.parentElement!).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  await page.elementLocator(remove).click()
  expect(change).toHaveBeenCalledWith(photos().slice(0, 6))
  expect(editor.textContent).toBe('保留这句草稿')
})

it('leaves generic phone photos and mixed/error file strips on their prior grid', async () => {
  const { render, strip } = await mount(347, 'light', false)
  expect(getComputedStyle(strip()).display).toBe('grid')
  const originalWidth = strip().querySelector('[data-slot="composer-attachment"]')!.getBoundingClientRect().width
  await render(photos().slice(0, 2))
  expect(strip().querySelector('[data-slot="composer-attachment"]')!.getBoundingClientRect().width).toBe(originalWidth)
  root!.unmount(); host!.remove()
  const signed = await mount(347, 'dark')
  const file: ComposerAttachment = { id: 'file', name: 'report.txt', kind: 'file', state: 'error', meta: '测试文件读取失败', retryable: true }
  await signed.render([...photos(), file])
  expect(signed.strip().hasAttribute('data-ready-photos')).toBe(false)
  expect(getComputedStyle(signed.strip()).display).toBe('grid')
  expect(host!.querySelector('[data-slot="composer-attachment-error"]')?.textContent).toContain('测试文件读取失败')
})
