// @vitest-environment jsdom
// @@@one-retry-layer: a chat file's reads already read again past a dropped line or a busy server inside the transfer
// (retryFileDownload). The preview says their last word at once, rather than reading three more times for about eight
// seconds, and reads again by itself once the link is back. A file its opener hosts (another machine's workspace) has no
// layer below the preview, which still reads it again by itself.
import { createElement, act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { link } from '@/lib/connection/link'

const read = vi.hoisted(() => ({ error: new Error('unset') as unknown, calls: 0, hold: null as null | Promise<void> }))
const t = vi.hoisted(() => (key: string) => key) // one function: the preview's read effect depends on it
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
vi.mock('@/lib/attachmentBytes', async (original) => ({
  ...await original<object>(),
  attachmentBytes: vi.fn(async () => { read.calls++; const held = read.hold; read.hold = null; if (held) await held; throw read.error }),
}))
const unreadableHolder = vi.hoisted(() => vi.fn(async (_itemId: string, _known?: unknown) => null))
vi.mock('@/lib/fileHost', async (original) => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))

const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); read.calls = 0; unreadableHolder.mockClear() })
afterEach(() => harness.cleanup())

const settle = () => act(async () => { await new Promise(done => setTimeout(done, 50)) })
const chatFile = { kind: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 10, source: { kind: 'item', itemId: 'f1' } }
const open = async (error: unknown, file: object = chatFile) => {
  read.error = error
  await harness.render(createElement(MessageFilePreview, { file, onClose() {} } as never))
  await settle()
  return harness.container.textContent ?? ''
}

it('a failure that comes the same way every time is said at once, read once', async () => {
  const text = await open(new Error('File has no media preview'))
  expect(read.calls).toBe(1)
  expect(text).toContain('attachmentView.fileUnavailable')
  expect(text).not.toContain('chatArea.filePreview.retrying')
  // The link coming back does not change it: it is not read again.
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(1)
})

it('a chat file the line failed is said at once, and read again when the link is back', async () => {
  // As desktop main hands back a transfer that ran out of retries: a FileDownloadFailure's code, no status.
  const text = await open(Object.assign(new Error('Attachment cdn failed on files after 90000ms (NETWORK_ERROR): egress timeout'), { code: 'NETWORK_ERROR' }))
  expect(read.calls).toBe(1)
  expect(text).toContain('chatArea.filePreview.interrupted')
  expect(text).not.toContain('chatArea.filePreview.retrying')
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(2)
})

it('a busy server (503) after the transfer\'s own retries is said at once; a refusal (404) offers no reading again', async () => {
  expect(await open(Object.assign(new Error('busy'), { status: 503 }))).toContain('chatArea.filePreview.serviceUnavailable')
  expect(read.calls).toBe(1)
  harness.cleanup(); harness = createReactHarness(); read.calls = 0
  await open(Object.assign(new Error('not found'), { status: 404 }))
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(1)
})

it('a file its opener hosts is still read again by itself: there is no transfer layer below the preview', async () => {
  let hostedReads = 0
  const hosted = { kind: 'file', fileName: 'plan.txt', mimeType: 'text/plain', sizeBytes: 10,
    source: { kind: 'hosted', key: 'plan', read: async () => { hostedReads++; throw new Error('interrupted') } } }
  const text = await open(null, hosted)
  expect(hostedReads).toBe(1)
  expect(text).toContain('chatArea.filePreview.retrying')
})

it('a chat file the line fails after the link already came back is read again at once', async () => {
  // The transfer is still spending its retries when the link comes back; its last word arrives after that.
  const last = Promise.withResolvers<void>()
  read.hold = last.promise
  await open(Object.assign(new Error('Attachment cdn failed (NETWORK_ERROR): fetch failed'), { code: 'NETWORK_ERROR' }))
  expect(read.calls).toBe(1)
  await act(async () => { link.os(false); link.os(true) })
  await act(async () => { last.resolve() })
  await settle()
  expect(read.calls).toBe(2)
})

it('where a file is kept is asked of the resolver while the backend is reachable, and judged without asking while it is down', async () => {
  const dropped = () => Object.assign(new Error('The SSH connection to this machine is not available (unreachable)'), { code: 'NETWORK_ERROR' })
  await act(async () => { link.os(true) })
  await open(dropped())
  expect(unreadableHolder).toHaveBeenLastCalledWith('f1', undefined)
  harness.cleanup(); harness = createReactHarness(); unreadableHolder.mockClear()
  await act(async () => { link.os(false) })
  await open(dropped())
  expect(unreadableHolder.mock.lastCall?.[1]).toBeDefined()
  await act(async () => { link.os(true) })
})

it('a link that came back and broke again during the read is not read again while it is still down', async () => {
  const last = Promise.withResolvers<void>()
  read.hold = last.promise
  await open(Object.assign(new Error('Attachment cdn failed (NETWORK_ERROR): fetch failed'), { code: 'NETWORK_ERROR' }))
  await act(async () => { link.os(false); link.os(true); link.os(false) })
  await act(async () => { last.resolve() })
  await settle()
  expect(read.calls).toBe(1)
  await act(async () => { link.os(true) })
  await settle()
  expect(read.calls).toBe(2)
})
