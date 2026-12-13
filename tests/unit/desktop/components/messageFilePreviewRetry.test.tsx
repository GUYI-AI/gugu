// @vitest-environment jsdom
// A preview reads a file again by itself only when the failure was the network's or a busy server's. A failure that comes
// the same way every time (a type the file service has no preview for, a refusal) is said at once: reading it three more
// times only kept the reason off the screen for about eight seconds.
import { createElement, act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'

const read = vi.hoisted(() => ({ error: new Error('unset') as unknown, calls: 0 }))
const t = vi.hoisted(() => (key: string) => key) // one function: the preview's read effect depends on it
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
vi.mock('@/lib/attachmentBytes', async (original) => ({
  ...await original<object>(),
  attachmentBytes: vi.fn(async () => { read.calls++; throw read.error }),
}))
vi.mock('@/lib/fileHost', async (original) => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder: async () => null }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))

const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); read.calls = 0 })
afterEach(() => harness.cleanup())

const open = async (error: unknown) => {
  read.error = error
  await harness.render(createElement(MessageFilePreview, {
    file: { kind: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 10, source: { kind: 'item', itemId: 'f1' } },
    onClose() {},
  } as never))
  await act(async () => { await new Promise(done => setTimeout(done, 50)) })
  return harness.container.textContent ?? ''
}

it('a failure that comes the same way every time is said at once, read once', async () => {
  const text = await open(new Error('File has no media preview'))
  expect(read.calls).toBe(1)
  expect(text).toContain('attachmentView.fileUnavailable')
})

it('a network failure is read again by itself before it is said', async () => {
  const text = await open(new TypeError('Failed to fetch'))
  expect(read.calls).toBe(1)
  expect(text).not.toContain('attachmentView.fileUnavailable')
  expect(text).toContain('chatArea.filePreview.retrying')
})

it('a busy server (503) is read again by itself; a refusal (404) is said at once', async () => {
  expect(await open(Object.assign(new Error('busy'), { status: 503 }))).toContain('chatArea.filePreview.retrying')
  harness.cleanup(); harness = createReactHarness(); read.calls = 0
  const refused = await open(Object.assign(new Error('not found'), { status: 404 }))
  expect(read.calls).toBe(1)
  expect(refused).not.toContain('chatArea.filePreview.retrying')
})
