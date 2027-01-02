// @vitest-environment jsdom
/**
 * Handing a file to another app: a phone reads the copy it already holds instead of downloading it again, says at once
 * that it is preparing, and shows no sheet once the person gave up.
 */
import type { Keeping } from '../../../../apps/desktop/shared/keeping'
import { Blob as NodeBlob } from 'node:buffer'
import { createHash } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import type { FileHandle, FileProgress, FileRevision } from '@gugu/core/shared/fileResolver'
import { resolveFile } from '@/lib/fileAccess'
import { withHandoverNotice } from '@/lib/handover'
import { shareToApps } from '@/platform/capacitorShare'

const leave = {} as Keeping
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
vi.mock('@/lib/sessionPublication', async original => ({ ...await original<object>(), getRendererSession: () => ({ user: { id: 'me' } }) }))
vi.mock('@/lib/notices', () => ({ notify: at.notify, dismissNotice: at.dismiss }))

const bytes = new TextEncoder().encode('a picture')
const revision: FileRevision = { source: 'managed-object', item_id: 'item', file_name: 'p.png', content_type: 'image/png', size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
const actor = { accountId: 'me', actorId: 'me' }

function handle(read: () => Promise<void> = async () => {}): FileHandle {
  return {
    status: 'ready', purpose: 'file', reader: actor, revision, read: vi.fn(), dispose: vi.fn(async () => {}),
    async *stream() { await read(); yield bytes },
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('caches', { match: at.kept })
  at.metadata.mockResolvedValue({ status: 'ready', revision })
  at.plugin.stage.mockImplementation(async ({ op }: { op: string }) => op === 'begin' ? { id: 'staged' } : undefined)
})

it('reads the copy the phone holds, without downloading the file again', async () => {
  // Node's Blob: the real read checks the sha, which streams the bytes, and jsdom's cannot.
  at.kept.mockResolvedValue({ blob: async () => new NodeBlob([bytes]) })
  const file = await resolveFile({ item_id: 'item' }, actor)
  if (file.status !== 'ready') throw new Error(file.status)
  const read: number[] = []
  for await (const part of file.stream()) read.push(...part)
  expect(read).toEqual([...bytes])
  expect(at.kept).toHaveBeenCalledWith(expect.stringContaining(`/account/me/sha256/${revision.sha256}`), { cacheName: 'gugu-attachments-v1' })
  expect(at.managed).not.toHaveBeenCalled()
})

it('downloads what the phone does not hold', async () => {
  at.kept.mockResolvedValue(undefined)
  at.managed.mockResolvedValue({ size: bytes.length, read: async () => bytes, dispose: async () => {} })
  const file = await resolveFile({ item_id: 'item' }, actor)
  if (file.status !== 'ready') throw new Error(file.status)
  await file.read(0, bytes.length)
  expect(at.managed).toHaveBeenCalledTimes(1)
})

it('shows no share sheet and lets the staged copy go once the person gives up', async () => {
  const controller = new AbortController()
  const first = handle(), second = handle(async () => controller.abort())
  await expect(shareToApps({ leave, files: [{ file: first, name: 'a.png' }, { file: second, name: 'b.png' }], signal: controller.signal })).rejects.toThrow()
  expect(at.plugin.share).not.toHaveBeenCalled()
  expect(second.dispose).toHaveBeenCalled()
  expect(at.plugin.stage).toHaveBeenCalledWith({ op: 'abort', id: 'staged' })
})

it('says it is preparing at once, then one figure over all the files that only goes up', async () => {
  const titles = () => at.notify.mock.calls.map(([notice]) => notice.title)
  await expect(withHandoverNotice('Preparing', async (_signal, open) => {
    expect(titles()).toEqual(['Preparing'])
    const reports: FileProgress[] = []
    for (const size of [100, 300, 400]) await open(async (progress) => { reports.push(progress); return { ...handle(), revision: { ...revision, size_bytes: size } } })
    reports[0]!(100, 100)
    reports[0]!(0, 0, true) // a stalled line leaves the figure
    reports[2]!(200, 400) // the second was already on this phone: it reported nothing
  })).resolves.toBe(true)
  expect(titles()).toEqual(['Preparing', 'Preparing 12%', 'Preparing 75%'])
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
