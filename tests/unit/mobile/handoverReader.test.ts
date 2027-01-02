/** Signed in as another account while a file's bytes are being read: no save, share or open screen comes up for it. */
import { beforeEach, expect, it, vi } from 'vitest'
import type { FileHandle } from '@gugu/core/shared/fileResolver'

const plugin = vi.hoisted(() => ({ stage: vi.fn(), save: vi.fn(), share: vi.fn(), open: vi.fn() }))
const here = vi.hoisted(() => ({ id: 'first' }))
const told = vi.hoisted(() => vi.fn())
vi.mock('@capacitor/core', async original => ({ ...await original<object>(), registerPlugin: () => plugin }))
vi.mock('@/lib/sessionPublication', () => ({ getRendererSession: () => ({ user: { id: here.id } }), observeRendererSession: () => () => {}, getRendererAccessToken: () => null }))
vi.mock('@/lib/files/fileAccess', () => ({ tellFileSaved: told }))

import { keepFile } from '@/lib/files/keepFile'
import { openInApps, saveStreamToDevice, shareToApps } from '@/platform/capacitorShare'

const actor = { accountId: 'first', actorId: 'first' }
const files = [{ ref: { item_id: 'item' }, name: 'a.txt', actor }]
const bytes = new TextEncoder().encode('hello')
const sha256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'

/** A file whose bytes arrive after `meanwhile`. */
const handle = (meanwhile: () => void): FileHandle => ({
  status: 'ready', purpose: 'file', reader: actor, revision: { source: 'managed-object', item_id: 'item', file_name: 'a.txt', content_type: 'text/plain', size_bytes: bytes.length, sha256 },
  read: vi.fn(), dispose: vi.fn(async () => {}),
  async *stream() { meanwhile(); yield bytes },
})

beforeEach(() => {
  vi.resetAllMocks()
  here.id = 'first'
  plugin.stage.mockImplementation(async ({ op }: { op: string }) => op === 'begin' ? { id: 'staged' } : undefined)
  plugin.save.mockResolvedValue({ saved: true })
})

it.each([
  ['save', plugin.save, (file: FileHandle) => keepFile(files, leave => saveStreamToDevice({ size: bytes.length, contentType: 'text/plain', stream: file.stream }, 'a.txt', leave))],
  ['share', plugin.share, (file: FileHandle) => keepFile(files, async leave => { await shareToApps({ files: [{ file, name: 'a.txt' }], leave }); return { saved: true } })],
  ['open', plugin.open, (file: FileHandle) => keepFile(files, async leave => { await openInApps(file, 'a.txt', leave); return { saved: true } })],
])('%s: the system is asked for a reader still signed in, and not once they left', async (_way, screen, out) => {
  await expect(out(handle(() => {}))).resolves.toMatchObject({ saved: true })
  expect(screen).toHaveBeenCalledTimes(1)
  expect(told).toHaveBeenCalledTimes(1)
  await expect(out(handle(() => { here.id = 'second' }))).resolves.toEqual({ saved: false })
  expect(screen).toHaveBeenCalledTimes(1)
  expect(told).toHaveBeenCalledTimes(1)
  expect(plugin.stage).toHaveBeenLastCalledWith({ op: 'abort', id: 'staged' })
})
