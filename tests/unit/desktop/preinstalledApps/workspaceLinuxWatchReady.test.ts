import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { canonicalPath, FilesRuntime } from '@gugu/session-core/files'
import { nativeWatchBackend } from '../../../../packages/session-core/src/services/fs-watch/impl/native-backend'
import { createWatchService } from '../../../../packages/session-core/src/services/fs-watch/impl/watch-service'
import { watchFeed, watchFile } from '../../../../apps/desktop/electron/session/main/core/extension-file-runtime'
import type { ExtensionFileChangeBatch } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'
import { until } from '../../../support/awaitCondition'

const { acquire } = vi.hoisted(() => ({ acquire: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/session/main/core/runtime/runtime-manager', () => ({ runtimeManager: { acquire } }))
vi.mock('../../../../apps/desktop/electron/session/main/lib/logger', () => ({ log: { info: vi.fn() } }))

async function watchFixture() {
  const root = canonicalPath(await realpath(await mkdtemp(join(tmpdir(), 'linux-watch-contract-'))))
  const attached = new Map<string, () => void>()
  const service = createWatchService({ backend: nativeWatchBackend({ platform: 'linux',
    subscribe: process.platform === 'linux' ? undefined : async (dir, deliver) => {
      attached.set(dir, () => deliver(null, [{ type: 'create', path: join(dir, 'sub', 'landmark.txt') }]))
      return { unsubscribe: async () => {} }
    },
  }) })
  const files = new FilesRuntime({ watcher: service })
  const release = vi.fn(async () => {})
  acquire.mockResolvedValue({ value: { files }, release })
  return { root, attached, release, async close() {
    await files.dispose()
    await service.dispose()
    await rm(root, { recursive: true, force: true })
  } }
}

it('does not acknowledge a Linux file feed until the actual directory watch can deliver a write', async () => {
  const fixture = await watchFixture()
  const events: ExtensionFileChangeBatch[] = []
  let stop: (() => void) | undefined
  try {
    const docs = join(fixture.root, 'docs')
    mkdirSync(join(docs, 'sub'), { recursive: true })
    stop = await watchFeed(fixture.root, docs, undefined, batch => events.push(batch))
    if (process.platform === 'linux') {
      writeFileSync(join(fixture.root, 'unrelated'), 'outside')
      writeFileSync(join(docs, 'sub', 'landmark.txt'), 'written after acknowledgement')
    } else fixture.attached.get(docs)!()
    await until('the change after acknowledgement reaches the feed', () => events.some(batch =>
      batch.kind === 'changes' && batch.changes.some(change => change.path === 'docs/sub/landmark.txt')))
    expect(JSON.stringify(events)).not.toContain('unrelated')
  } finally {
    stop?.()
    await fixture.close()
  }
  expect(fixture.release).toHaveBeenCalledOnce()
}, 12_000)

it('does not acknowledge a Linux file feed that has no working named watcher', async () => {
  const fixture = await watchFixture()
  try {
    await expect(watchFeed(fixture.root, join(fixture.root, 'gone'), undefined, vi.fn())
      .then(stop => stop())).rejects.toMatchObject({ code: 'not-found' })
    expect(fixture.attached.size).toBe(0)
    expect(fixture.release).toHaveBeenCalledOnce()
  } finally {
    await fixture.close()
  }
}, 12_000)

it.runIf(process.platform === 'linux')('descends after the parent returns before a missing document', async () => {
  const fixture = await watchFixture()
  const folder = join(fixture.root, 'docs'), file = join(folder, 'note.md')
  const heard: string[] = []
  const stop = await watchFile(fixture.root, file, update => heard.push(update.kind))
  try {
    mkdirSync(folder)
    await vi.waitFor(() => expect(heard).toContain('resync'), { timeout: 5000 })
    writeFileSync(file, 'returned in a later batch')
    await vi.waitFor(() => expect(heard).toContain('changes'), { timeout: 5000 })
  } finally {
    stop()
    await fixture.close()
  }
})
