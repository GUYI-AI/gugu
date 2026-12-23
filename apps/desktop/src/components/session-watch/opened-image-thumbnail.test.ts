// An image card's thumbnail is read the way the phone opens the card: through the session's machine, which only gives
// files that session recorded as opened (`readOpenedFile`, its refusal is pinned in session-timeline/service.test.ts).
// Here a picture saved outside the working copy (the gugu file store) on a local and on a remote session.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionpageOpenedFileReadRequest } from '@gugu/session-core/session-record/contract'
import { OUTPUT_THUMBNAIL_MAX_BYTES, readOpenedImageThumbnail } from './opened-output-open'
import { readConversationFile } from './sessionTimelineClient'

// One machine: what each session recorded as opened, and the read its sessionOpenedFileRead answers with.
const machine = vi.hoisted(() => ({ opened: new Map<string, string[]>(), reads: [] as Array<{ on: string, conversationId: string, path: string }> }))
async function answer(on: string, request: SessionpageOpenedFileReadRequest) {
  machine.reads.push({ on, conversationId: request.conversationId, path: request.path })
  if (!machine.opened.get(request.conversationId)?.includes(request.path)) {
    return { ok: false as const, error: { code: 'not_opened', message: `not opened: ${request.path}` } }
  }
  const bytes = readFileSync(request.path)
  const data = bytes.subarray(request.offset, request.offset + request.length).toString('base64')
  return { ok: true as const, value: { size: bytes.length, etag: 'v1', data } }
}
vi.mock('@/session/renderer/lib/ipc', () => ({
  rpcOn: (device: string | null) => ({ sessionTimeline: { sessionOpenedFileRead: (request: SessionpageOpenedFileReadRequest) => answer(device ?? 'local', request) } }),
  events: {},
}))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({
  readOpenedFileChunk: async (deviceId: string, request: SessionpageOpenedFileReadRequest) => {
    const result = await answer(deviceId, request)
    if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code })
    return result.value
  },
}))

const home = mkdtempSync(join(tmpdir(), 'thumb-home-'))
const workspace = join(home, 'project')
const store = join(home, 'gugu-home', 'file-store', 'bac4eb')
mkdirSync(workspace, { recursive: true })
mkdirSync(store, { recursive: true })
const picture = join(store, 'image-bac4ebf54d60.jpeg')
const neighbour = join(store, 'image-0000000000aa.jpeg')
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
writeFileSync(picture, jpeg)
writeFileSync(neighbour, jpeg)

beforeEach(() => {
  machine.opened.clear()
  machine.reads.length = 0
})

describe.each([
  { kind: 'local', local: true, deviceId: '', on: 'local' },
  { kind: 'remote', local: false, deviceId: 'device-b', on: 'device-b' },
])('$kind session', ({ local, deviceId, on }) => {
  const read = (request: SessionpageOpenedFileReadRequest) => readConversationFile(local, deviceId, request)

  it('does not read a document: there is no picture in its bytes', async () => {
    const deck = join(store, 'deck.pptx')
    writeFileSync(deck, jpeg)
    machine.opened.set('fox', [deck])
    expect(await readOpenedImageThumbnail(read, 'fox', deck)).toBeNull()
    expect(machine.reads).toEqual([])
  })

  it('shows a picture it opened outside the working copy', async () => {
    machine.opened.set('fox', [picture])
    const blob = await readOpenedImageThumbnail(read, 'fox', picture)
    expect(blob?.type).toBe('image/jpeg')
    expect(Buffer.from(await blob!.arrayBuffer())).toEqual(jpeg)
    expect(machine.reads).toEqual([{ on, conversationId: 'fox', path: picture }])
  })

  it('reads nothing the session did not open: a neighbouring file, or a file another session opened', async () => {
    machine.opened.set('fox', [picture])
    machine.opened.set('other', [neighbour])
    await expect(readOpenedImageThumbnail(read, 'fox', neighbour)).rejects.toMatchObject({ code: 'not_opened' })
    await expect(readOpenedImageThumbnail(read, 'other', picture)).rejects.toMatchObject({ code: 'not_opened' })
  })
})

it('leaves a picture over the thumbnail limit as an icon after its first chunk', async () => {
  const size = OUTPUT_THUMBNAIL_MAX_BYTES + 1
  const read = vi.fn(async () => ({ size, etag: 'v1', data: Buffer.alloc(512 * 1024).toString('base64') }))
  expect(await readOpenedImageThumbnail(read, 'fox', picture)).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})
