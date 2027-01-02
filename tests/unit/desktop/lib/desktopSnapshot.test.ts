// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { FILE_CHUNK_BYTES, shownFileBlob } from '@gugu/core/shared/fileResolver'
import { resolveFile } from '@/lib/fileAccess'

const calls = vi.hoisted(() => {
  const invoke = vi.fn()
  vi.stubGlobal('electronAPI', { invoke, eventOn: () => () => {} })
  return { invoke, metadata: vi.fn(), fetch: vi.fn() }
})
vi.mock('@gugu/core/cloud/fileMetadata', () => ({ createFileMetadataLoader: () => calls.metadata }))

const bytes = new Uint8Array(FILE_CHUNK_BYTES + 23).fill(65)
const revision = { source: 'managed-object', file_name: 'report.html', content_type: 'text/html', size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
const url = 'gugu-preview://fixture/' + revision.sha256

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', calls.fetch)
  calls.metadata.mockResolvedValue({ status: 'ready', ...revision })
  calls.invoke.mockImplementation(async (_channel, { op }) => {
    if (op === 'stored') return null
    if (op === 'cloud') return { id: 'copy', url, size: bytes.length }
    if (op === 'dispose') return
    throw new Error('Unexpected operation ' + op)
  })
})
afterAll(() => vi.unstubAllGlobals())

async function open(signal?: AbortSignal) {
  const file = await resolveFile({ item_id: 'item' }, { accountId: 'reader', actorId: 'reader' }, { showFirst: true, signal })
  if (file.status !== 'ready') throw new Error(file.status)
  return file
}

it('reads a verified desktop snapshot in one response and releases it after acknowledgement', async () => {
  calls.fetch.mockResolvedValue(new Response(bytes))
  const { blob, acknowledged } = await shownFileBlob(await open())
  await acknowledged
  expect(blob.type).toBe('text/html')
  expect(createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex')).toBe(revision.sha256)
  expect(calls.fetch).toHaveBeenCalledOnce()
  expect(calls.fetch).toHaveBeenCalledWith(url, { signal: expect.anything() })
  expect(calls.invoke.mock.calls.map(([, request]) => request.op)).toEqual(['stored', 'cloud', 'dispose'])
})

it('keeps a random access read bounded to its requested range', async () => {
  calls.fetch.mockResolvedValue(new Response(bytes.slice(1, 3), { status: 206 }))
  const file = await open()
  try {
    expect([...await file.read(1, 2)]).toEqual([65, 65])
    expect(calls.fetch).toHaveBeenCalledWith(url, expect.objectContaining({ headers: { Range: 'bytes=1-2' } }))
  } finally { await file.dispose() }
})

it('rejects a truncated whole response and disposes the snapshot', async () => {
  calls.fetch.mockResolvedValue(new Response(bytes.slice(1)))
  await expect(shownFileBlob(await open())).rejects.toThrow('changed while it was read')
  expect(calls.invoke).toHaveBeenLastCalledWith('files:read', expect.objectContaining({ op: 'dispose' }))
})

it('does not return a completed Blob after the reader is cancelled', async () => {
  const controller = new AbortController()
  calls.fetch.mockImplementation(async () => {
    controller.abort(new Error('reader gone'))
    return new Response(bytes)
  })
  await expect(shownFileBlob(await open(controller.signal))).rejects.toThrow('reader gone')
  expect(calls.invoke).toHaveBeenLastCalledWith('files:read', expect.objectContaining({ op: 'dispose' }))
})
