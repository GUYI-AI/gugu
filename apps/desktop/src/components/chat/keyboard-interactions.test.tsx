// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatPickSheet } from './ChatPickSheet'
import { MessageFilePreviewPanel } from './MessageFilePreviewPanel'

vi.mock('../ui/Sheet', () => ({
  Sheet: ({ children }: { children: ReactNode }) => children,
}))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('picks a real group and disclosed topic with Enter and Space, without double-toggling or submitting', async () => {
  const toggle = vi.fn()
  const submit = vi.fn()
  await act(async () => root.render(
    <ChatPickSheet testId="synthetic-picker" title="Pick" sections={[{
      id: 'groups', more: 0, rows: [{
        item: { id: 'one', name: 'Group', face: () => null }, more: 0,
        topics: [{ id: 'topic', name: 'Topic', face: () => null }],
      }],
    }]} selected={new Set()} query="" placeholder="Find" empty="Empty" actionLabel="Apply"
    onClose={vi.fn()} onQuery={vi.fn()} onAction={submit} onToggle={toggle} />,
  ))
  const group = host.querySelector<HTMLElement>('[data-pick-row=one]')!
  expect(group.tabIndex).toBe(0)
  group.focus()
  expect(document.activeElement).toBe(group)
  await act(async () => {
    group.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    group.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }))
  })
  expect(toggle.mock.calls).toEqual([['one']])
  expect(host.querySelector('[data-pick-row=topic]')).toBeNull()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-pick-disclosure=one]')!.click())
  const topic = host.querySelector<HTMLElement>('[data-pick-row=topic]')!
  expect(topic.tabIndex).toBe(0)
  await act(async () => topic.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })))
  expect(toggle.mock.calls).toEqual([['one'], ['topic']])
  expect(submit).not.toHaveBeenCalled()
})

it('renders the file preview image as a real button only when the viewer can open', async () => {
  const open = vi.fn()
  const picture = (onOpenImage?: () => void) => (
    <MessageFilePreviewPanel file={{ fileName: 'Synthetic.png', mimeType: 'image/png', sizeBytes: 10 }}
      loading={false} kind="image" content="data:image/png;base64,AA==" onClose={vi.fn()} onOpenImage={onOpenImage} />
  )
  await act(async () => root.render(picture(open)))
  const image = host.querySelector('[data-testid=message-file-preview-image]')!
  const button = image.closest('button')!
  expect(button.type).toBe('button')
  expect(image.getAttribute('alt')).toBe('Synthetic.png')
  await act(async () => button.click())
  expect(open).toHaveBeenCalledOnce()
  await act(async () => root.render(picture()))
  expect(host.querySelector('[data-testid=message-file-preview-image]')?.closest('button')).toBeNull()
})
