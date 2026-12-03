import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { cloudFileProviders } from '../../../../packages/core/src/cloud/fileProviders'
import type { FileSink } from '../../../../packages/core/src/shared/fileDigest'
import {
  createFileResolver, fileBlob, FileReadRevokedError, parseFileMetadata, type FileBytes, type FileHandle,
} from '../../../../packages/core/src/shared/fileResolver'

const text = '# Notes\n\nminutes, second draft\n'
const encode = (value: string) => new TextEncoder().encode(value)
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const actor = { accountId: 'reader', actorId: 'reader' }
const updatedAt = '2026-12-03T10:00:00.123456Z'
// The attachments function's answer for a text document (file-resolve; file-download adds its `text`).
const live = (now: string) => ({ status: 'ready', source: 'live-document', item_id: 'notes', chat_id: 'chat', file_name: 'notes.md',
  content_type: 'text/markdown', size_bytes: encode(now).byteLength, sha256: sha(encode(now)), updated_at: updatedAt })

function fixture(download: () => string = () => text) {
  const routes: string[] = []
  const api = vi.fn<typeof fetch>(async (url) => {
    const route = String(url).split('/').at(-1)!
    routes.push(route)
    if (route === 'file-resolve') return Response.json(live(text))
    if (route === 'file-download') return Response.json({ ...live(download()), text: download() })
    throw new Error(`unexpected route ${route}`)
  })
  const object = vi.fn<typeof fetch>(async () => { throw new Error('a text document has no object to fetch') })
  // This machine's bytes, by sha: what a read committed (the desktop's file cache, a page's Cache Storage).
  const kept = new Map<string, Uint8Array>()
  const bytesOf = (data: Uint8Array): FileBytes => ({ size: data.byteLength, read: async (offset, length) => data.slice(offset, offset + length), dispose: async () => {} })
  const sink = async (): Promise<FileSink> => {
    const parts: Uint8Array[] = []
    return { write: async part => { parts.push(part.slice()) }, abort: async () => {}, commit: async () => {
      const joined = new Uint8Array(Buffer.concat(parts))
      kept.set(sha(joined), joined)
      return bytesOf(joined)
    } }
  }
  const cloud = cloudFileProviders({ endpoint: async () => ({ supabaseUrl: 'https://signer.invalid', anonKey: 'fixture', token: 'fixture', fetch: api }),
    fetch: object, sink, cache: { get: async () => null, put: async () => {}, clear: async () => {} } })
  const resolve = createFileResolver({ ...cloud, local: async () => null, ssh: async () => null,
    here: async (sha256) => { const held = kept.get(sha256); return held ? bytesOf(held) : null } })
  return { cloud, resolve, routes, object, kept }
}

const blobText = async (file: FileHandle) => new TextDecoder().decode(new Uint8Array(await (await fileBlob(file)).arrayBuffer()))

it('parses a text document as the resolver and the attachments function name it', () => {
  // A message's file_metadata (chat.file_resolve_as): no object, named a managed object with `live_document`.
  const row = { status: 'ready', source: 'managed-object', live_document: true, item_id: 'notes', version: 1, current_version: 1, chat_id: 'chat',
    message_id: 'sent', file_name: 'notes.md', content_type: 'text/markdown', size_bytes: 12, sha256: 'a'.repeat(64), read_only: false, updated_at: updatedAt }
  expect(parseFileMetadata(row, { message_id: 'sent' })).toMatchObject({ status: 'ready', revision: { source: 'live-document', item_id: 'notes', size_bytes: 12, read_only: false } })
  expect(parseFileMetadata(live(text), { item_id: 'notes' })).toMatchObject({ status: 'ready',
    revision: { source: 'live-document', item_id: 'notes', size_bytes: encode(text).byteLength, sha256: sha(encode(text)), updated_at: updatedAt } })
  // A document is a folder file: one that names no item is not a document.
  expect(() => parseFileMetadata({ ...live(text), item_id: undefined })).toThrow('Invalid file revision')
})

it('reads a document\'s bytes from its inline text, never from storage, and finds them again by their sha', async () => {
  const f = fixture()
  const file = await f.resolve({ item_id: 'notes' }, actor) as FileHandle
  expect(file.revision).toMatchObject({ source: 'live-document', sha256: sha(encode(text)), updated_at: updatedAt })
  expect(await blobText(file)).toBe(text)
  expect(f.routes).toEqual(['file-resolve', 'file-download'])
  expect(f.object).not.toHaveBeenCalled()
  expect(f.kept.get(sha(encode(text)))).toEqual(encode(text))

  // Known: its bytes are here by that sha; the server is only asked whether the sha still stands.
  const again = await f.resolve({ item_id: 'notes' }, actor, { lastKnown: file.revision }) as FileHandle
  await again.acknowledgement!()
  expect(await blobText(again)).toBe(text)
  expect(f.routes).toEqual(['file-resolve', 'file-download', 'file-resolve'])
})

it('refuses the text when it moved on since the document was resolved', async () => {
  const f = fixture(() => `${text}one more line\n`)
  const file = await f.resolve({ item_id: 'notes' }, actor) as FileHandle
  const read = fileBlob(file)
  await expect(read).rejects.toBeInstanceOf(FileReadRevokedError)
  await expect(read).rejects.toHaveProperty('reason', 'revision')
  expect(f.kept.size).toBe(0)
})

it('saves a document through the same check, into the saver\'s sink', async () => {
  const f = fixture()
  const written: Uint8Array[] = []
  const saved: FileBytes = { size: encode(text).byteLength, read: async () => new Uint8Array(), dispose: async () => {} }
  const metadata = await f.cloud.metadata({ ref: { item_id: 'notes' }, actor })
  if (metadata.status !== 'ready') throw new Error('expected a ready document')
  await expect(f.cloud.download!(metadata.revision, { ref: { item_id: 'notes' }, actor },
    { write: async part => { written.push(part.slice()) }, abort: async () => {}, commit: async () => saved })).resolves.toBe(saved)
  expect(new TextDecoder().decode(Buffer.concat(written))).toBe(text)
  expect(f.object).not.toHaveBeenCalled()
})
