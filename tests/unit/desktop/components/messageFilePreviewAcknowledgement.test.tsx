// @vitest-environment jsdom
// A file preview shows bytes before the server's read acknowledgement. Only a refusal takes them down; an acknowledgement
// that does not arrive (offline, a timeout) says nothing about the bytes, and they stay.
import { createElement, act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileReadRevokedError } from '@gugu/core/shared/fileResolver'
import { createReactHarness } from '../../../support/testHarness'

const bytes = vi.hoisted(() => ({ acknowledged: Promise.resolve() as Promise<void> }))
const t = vi.hoisted(() => (key: string) => key) // one function: the preview's read effect depends on it
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
vi.mock('@/lib/attachmentBytes', async (original) => ({
  ...await original<object>(),
  attachmentBytes: vi.fn(async () => ({ status: 'ready', blob: new Blob(['shown text']), link: {}, acknowledged: bytes.acknowledged })),
}))
vi.mock('@/lib/fileHost', async (original) => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder: async () => null }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))

const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

const open = async (acknowledged: Promise<void>) => {
  acknowledged.catch(() => undefined)
  bytes.acknowledged = acknowledged
  await harness.render(createElement(MessageFilePreview, {
    file: { kind: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 10, source: { kind: 'item', itemId: 'f1', version: 1 } },
    onClose() {},
  } as never))
  await act(async () => { await new Promise(done => setTimeout(done, 20)) })
  return harness.container.textContent ?? ''
}

it('offline or a timeout: the shown bytes stay', async () => {
  expect(await open(Promise.reject(new TypeError('fetch failed')))).toContain('shown text')
})

it('a refusal takes them down and says why', async () => {
  const text = await open(Promise.reject(new FileReadRevokedError('access')))
  expect(text).not.toContain('shown text')
  expect(text).toContain('attachmentView.fileNoAccess')
})
