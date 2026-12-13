import { writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { canonicalPath, FilesRuntime } from '@gugu/session-core/files'
import { DirectoryWatch } from '../../../../packages/session-core/src/services/fs-watch/impl/directory-watch'
import { nativeWatchBackend } from '../../../../packages/session-core/src/services/fs-watch/impl/native-backend'
import { createWatchService } from '../../../../packages/session-core/src/services/fs-watch/impl/watch-service'
import { watchFeed } from '../../../../apps/desktop/electron/session/main/core/extension-file-runtime'
import type { ExtensionFileChangeBatch } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'
import { until } from '../../../support/awaitCondition'

// Exercise the Linux watch topology even when this suite runs on macOS; the directory uses the real Node filesystem watch.
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), platform: () => 'linux' }))
const { acquire } = vi.hoisted(() => ({ acquire: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/session/main/core/runtime/runtime-manager', () => ({ runtimeManager: { acquire } }))
vi.mock('../../../../apps/desktop/electron/session/main/lib/logger', () => ({ log: { info: vi.fn() } }))

async function watchFixture() {
  const root = canonicalPath(await realpath(await mkdtemp(join(tmpdir(), 'linux-watch-contract-'))))
  const attached = new Map<string, () => void>()
  const service = createWatchService({ backend: nativeWatchBackend({ platform: 'linux', directory: (dir, deliver, ...rest) => {
    const directory = new DirectoryWatch(dir, deliver, ...rest)
    void directory.ready().then(() => attached.set(dir, () => {
      const path = join(dir, 'landmark.txt')
      // Only Linux can exercise inotify. Elsewhere inject its event, not the host's FSEvents latency.
      if (process.platform === 'linux') writeFileSync(path, 'written just after acknowledgement')
      else deliver([{ kind: 'create', path }])
    }), () => undefined)
    return directory
  } }) })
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
    stop = await watchFeed(fixture.root, fixture.root, () => true, rel => rel, batch => events.push(batch))
    const write = fixture.attached.get(fixture.root)
    expect(write).toBeDefined()
    write!()
    await until('the change after acknowledgement reaches the feed', () => events.some(batch =>
      batch.kind === 'changes' && batch.changes.some(change => change.path === 'landmark.txt')))
  } finally {
    stop?.()
    await fixture.close()
  }
  expect(fixture.release).toHaveBeenCalledOnce()
}, 12_000)

it('does not acknowledge a Linux file feed that has no working named watcher', async () => {
  const fixture = await watchFixture()
  try {
    await expect(watchFeed(fixture.root, join(fixture.root, 'gone'), () => true, rel => rel, vi.fn())
      .then(stop => stop())).rejects.toMatchObject({ code: 'not-found' })
    expect(fixture.attached.size).toBe(0)
    expect(fixture.release).toHaveBeenCalledOnce()
  } finally {
    await fixture.close()
  }
}, 12_000)
