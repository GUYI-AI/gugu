// @vitest-environment jsdom
/**
 * Handing a file to another app: a phone reads the copy it already holds instead of downloading it again, says at once
 * that it is preparing, and shows no sheet once the person gave up.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import type { FileHandle, FileRevision } from '@gugu/core/shared/fileResolver'
import { resolveFile } from '@/lib/fileAccess'
import { withHandoverNotice } from '@/lib/handover'
import { shareToApps } from '@/platform/capacitorShare'

const at = vi.hoisted(() => ({
  managed: vi.fn(), kept: vi.fn(), metadata: vi.fn(),
  plugin: { stage: vi.fn(), share: vi.fn() },
  notify: vi.fn(), dismiss: vi.fn(),
}))
vi.mock('@capacitor/core', async original => ({ ...await original<object>(), registerPlugin: () => at.plugin }))
vi.mock('@gugu/core/cloud/fileProviders', async original => ({
  ...await original<object>(),
  cloudFileProviders: () => ({ metadata: at.metadata, managed: at.managed }),
}))
vi.mock('@/lib/attachmentLocalCopies', () => ({ keptAttachmentCopy: at.kept }))
vi.mock('@/lib/notices', () => ({ notify: at.notify, dismissNotice: at.dismiss }))

const bytes = new TextEncoder().encode('a picture')
const revision: FileRevision = { source: 'managed-object', item_id: 'item', file_name: 'p.png', content_type: 'image/png', size_bytes: bytes.length, sha256: 'a'.repeat(64) }
const actor = { accountId: 'me', actorId: 'me' }

function handle(read: () => Promise<void> = async () => {}): FileHandle {
  return {
    status: 'ready', purpose: 'file', reader: actor, revision, read: vi.fn(), dispose: vi.fn(async () => {}),
    async *stream() { await read(); yield bytes },
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  at.metadata.mockResolvedValue({ status: 'ready', revision })
  at.plugin.stage.mockImplementation(async ({ op }: { op: string }) => op === 'begin' ? { id: 'staged' } : undefined)
})

it('reads the copy the phone holds, without downloading the file again', async () => {
  at.kept.mockResolvedValue(new Blob([bytes]))
  const file = await resolveFile({ item_id: 'item' }, actor)
  if (file.status !== 'ready') throw new Error(file.status)
  const read: number[] = []
  for await (const part of file.stream()) read.push(...part)
  expect(read).toEqual([...bytes])
  expect(at.kept).toHaveBeenCalledWith(revision.sha256, '')
  expect(at.managed).not.toHaveBeenCalled()
})

it('downloads what the phone does not hold', async () => {
  at.kept.mockResolvedValue(null)
  at.managed.mockResolvedValue({ size: bytes.length, read: async () => bytes, dispose: async () => {} })
  const file = await resolveFile({ item_id: 'item' }, actor)
  if (file.status !== 'ready') throw new Error(file.status)
  await file.read(0, bytes.length)
  expect(at.managed).toHaveBeenCalledTimes(1)
})

it('shows no share sheet and lets the staged copy go once the person gives up', async () => {
  const controller = new AbortController()
  const first = handle(), second = handle(async () => controller.abort())
  await expect(shareToApps({ files: [{ file: first, name: 'a.png' }, { file: second, name: 'b.png' }], signal: controller.signal })).rejects.toThrow()
  expect(at.plugin.share).not.toHaveBeenCalled()
  expect(second.dispose).toHaveBeenCalled()
  expect(at.plugin.stage).toHaveBeenCalledWith({ op: 'abort', id: 'staged' })
})

it('says it is preparing at once, then how far the files being read have come', async () => {
  await expect(withHandoverNotice('Preparing', async (_signal, track) => {
    expect(at.notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Preparing', waiting: true }))
    track() // already on this phone: reports nothing, and does not count
    const report = track()
    report(50, 200)
    report(0, 0, true)
  })).resolves.toBe(true)
  expect(at.notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Preparing 25%' }))
  expect(at.dismiss).toHaveBeenCalledWith('handover')
})

it('abandons the handover when its notice is closed, or a newer one starts', async () => {
  const closed = withHandoverNotice('Preparing', (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
  at.notify.mock.lastCall![0].onDismiss()
  await expect(closed).resolves.toBe(false)
  const older = withHandoverNotice('Preparing', (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
  await withHandoverNotice('Preparing', async () => {})
  await expect(older).resolves.toBe(false)
})
