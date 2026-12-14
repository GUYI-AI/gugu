// @vitest-environment jsdom
// A file of a type with no preview is read once when its size is known and at most UNKNOWN_TEXT_MAX_BYTES: text bytes
// (strict UTF-8, no NUL) are shown read-only as text; anything else, or a larger file (never read), stays "not supported".
import { createElement, act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { classifyDocumentPreview, UNKNOWN_TEXT_MAX_BYTES } from '@/components/chat/documentPreview'
import { createReactHarness } from '../../../support/testHarness'

const bytes = vi.hoisted(() => ({ blob: new Blob([]) }))
const t = vi.hoisted(() => (key: string) => key) // one function: the preview's read effect depends on it
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
const attachmentBytes = vi.hoisted(() => vi.fn(async () => ({ status: 'ready', blob: bytes.blob, link: {}, acknowledged: Promise.resolve() })))
vi.mock('@/lib/attachmentBytes', async (original) => ({ ...await original<object>(), attachmentBytes }))
vi.mock('@/lib/fileHost', async (original) => ({ ...await original<object>(), useHolderBack: () => undefined, offlineHolder: async () => null }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))

const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); attachmentBytes.mockClear() })
afterEach(() => harness.cleanup())

const open = async (fileName: string, content: BlobPart, sizeBytes?: number) => {
  bytes.blob = new Blob([content])
  await harness.render(createElement(MessageFilePreview, {
    file: { kind: 'file', fileName, mimeType: 'application/octet-stream', sizeBytes: sizeBytes ?? bytes.blob.size, source: { kind: 'item', itemId: 'f1' } },
    onClose() {},
  } as never))
  await act(async () => { await new Promise(done => setTimeout(done, 20)) })
  return harness.container.textContent ?? ''
}

it('UTF-8 text of an unknown type is shown as text', async () => {
  const text = await open('memory.bin', '# 偏好\n早上 8 点前不要打扰。')
  expect(text).toContain('早上 8 点前不要打扰。')
  expect(text).not.toContain('chatArea.filePreview.unsupported')
})

it('binary bytes still say the type is not supported', async () => {
  expect(await open('photo.bin', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]))).toContain('chatArea.filePreview.unsupported')
  expect(await open('nul.bin', 'text\u0000with a NUL')).toContain('chatArea.filePreview.unsupported')
})

it('a file over the cap is not read', async () => {
  expect(await open('big.log.bin', 'plain text', UNKNOWN_TEXT_MAX_BYTES + 1)).toContain('chatArea.filePreview.unsupported')
  expect(attachmentBytes).not.toHaveBeenCalled()
})

it('does not treat the entire name of an extensionless attachment as its suffix', () => {
  const kind = (fileName: string, mimeType = 'application/octet-stream') => classifyDocumentPreview({ fileName, mimeType })
  expect(kind('PDF')).toBe('unsupported')
  expect(kind('PDF', 'text/plain')).toBe('text')
  expect(kind('document', 'application/pdf')).toBe('pdf')
  expect(kind('report.PDF')).toBe('pdf')
  expect(kind('.json')).toBe('text')
})

it('checks the actual bytes of an extensionless file named json', async () => {
  expect(await open('json', 'part\u0000two')).toContain('chatArea.filePreview.unsupported')
  expect(attachmentBytes).toHaveBeenCalledOnce()
})

it('still shows an extensionless text file at the unknown-size limit', async () => {
  expect(await open('txt', 'plain text', UNKNOWN_TEXT_MAX_BYTES)).toContain('plain text')
  expect(attachmentBytes).toHaveBeenCalledOnce()
})

it('does not download an oversized unknown file just because it is named txt', async () => {
  const text = await open('txt', 'plain text', UNKNOWN_TEXT_MAX_BYTES + 1)
  expect(attachmentBytes).not.toHaveBeenCalled()
  expect(text).toContain('chatArea.filePreview.unsupported')
})
