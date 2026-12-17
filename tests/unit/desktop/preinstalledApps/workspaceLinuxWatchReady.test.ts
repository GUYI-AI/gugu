import { mkdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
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
  return { root, attached, release, service, async close() {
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

it.runIf(process.platform === 'linux').each(['docs/sub', 'docs'])(
  'replaces all watches below a moved %s and ignores subsequent writes to the old tree', async moved => {
    const fixture = await watchFixture()
    const sub = join(fixture.root, 'docs/sub')
    const file = join(sub, 'note.md')
    const heard = { file: [] as string[], document: [] as string[], folder: [] as string[] }
    const stops: Array<() => void> = []
    try {
      mkdirSync(sub, { recursive: true })
      writeFileSync(file, 'original')
      for (const kind of ['file', 'folder', 'document'] as const) {
        stops.push(await watchFile(fixture.root, kind === 'folder' ? sub : file, update => {
          if (update.kind === 'resync') heard[kind].push('resync')
          else if (update.changes.some(change => change.path === file)) heard[kind].push('changes')
        }, kind))
      }
      const old = join(fixture.root, 'old')
      renameSync(join(fixture.root, moved), old)
      mkdirSync(sub, { recursive: true })
      await until('all leases have followed the replacement', () => Object.values(heard).every(list => list.includes('resync')))
      for (const list of Object.values(heard)) list.length = 0
      writeFileSync(file, 'new tree')
      await until('all readers observe a new write', () => Object.values(heard).every(list => list.includes('changes')))
      for (const list of Object.values(heard)) list.length = 0
      writeFileSync(join(old, moved === 'docs' ? 'sub/note.md' : 'note.md'), 'moved tree')
      writeFileSync(join(sub, 'marker'), 'folder feed barrier')
      // A later, separate write to the live tree has to reach all three readers.
      writeFileSync(file, 'live again')
      await until('second live write', () => Object.values(heard).every(list => list.includes('changes')))
      for (const list of Object.values(heard)) expect(list).toEqual(['changes'])
    } finally {
      for (const stop of stops) stop()
      await fixture.close()
    }
  }, 12_000)

it.runIf(process.platform === 'linux')('keeps the reader when remounting with a missing parent', async () => {
  const fixture = await watchFixture()
  const dir = join(fixture.root, 'docs/sub'), file = join(dir, 'note.md')
  const heard: string[] = []
  const stop = await watchFile(fixture.root, file, update => heard.push(update.kind), 'file')
  try {
    mkdirSync(dir, { recursive: true })
    await until('reopened file follows its ancestors', () => heard.includes('resync'))
    writeFileSync(file, 'after restore')
    await until('write after remount', () => heard.includes('changes'))
  } finally {
    stop()
    await fixture.close()
  }
}, 12_000)

it.runIf(process.platform === 'linux')('follows a replaced workspace root by name without watching sibling subtrees', async () => {
  const fixture = await watchFixture()
  const root = canonicalPath(join(fixture.root, 'workspace'))
  const moved = join(fixture.root, 'moved')
  const file = join(root, 'docs/note.md')
  mkdirSync(join(root, 'docs'), { recursive: true })
  const heard: string[] = []
  const stop = await watchFeed(root, root, undefined, batch => {
    if (batch.kind === 'resync') heard.push('resync')
    else if (batch.kind === 'changes') heard.push(...batch.changes.map(change => change.path))
  })
  try {
    writeFileSync(file, 'initial')
    await until('initial write in the named root', () => heard.includes('docs/note.md'))
    heard.length = 0
    renameSync(root, moved)
    await until('the named root disappeared', () => heard.includes('resync'))
    heard.length = 0
    mkdirSync(join(root, 'docs'), { recursive: true })
    await until('the replacement is ready', () => heard.includes('resync'))
    heard.length = 0
    writeFileSync(join(moved, 'docs/old-only.md'), 'outside the workspace')
    writeFileSync(join(fixture.root, 'sibling.md'), 'outside the workspace')
    writeFileSync(file, 'first new write')
    await until('first new write', () => heard.includes('docs/note.md'))
    const first = heard.length
    writeFileSync(file, 'second new write')
    await until('second new write', () => heard.length > first)
    expect([...new Set(heard)]).toEqual(['docs/note.md'])
  } finally {
    stop()
    await fixture.close()
  }
  expect(fixture.release).toHaveBeenCalledOnce()
}, 12_000)

it.runIf(process.platform === 'linux')('rebinds both readers after an immediate rmdir and mkdir of the workspace', async () => {
  const fixture = await watchFixture()
  const root = canonicalPath(join(fixture.root, 'workspace'))
  mkdirSync(root)
  const readers = [new Set<string>(), new Set<string>()]
  const stops: Array<() => void> = []
  try {
    for (const heard of readers) {
      stops.push(await watchFeed(root, root, undefined, batch => {
        if (batch.kind === 'resync') heard.add('resync')
        if (batch.kind === 'changes') for (const change of batch.changes) heard.add(change.path)
      }))
    }
    rmdirSync(root)
    mkdirSync(root)
    await until('both readers on the replacement', () => readers.every(heard => heard.has('resync')))
    for (const file of ['one', 'two', 'three', 'four']) {
      writeFileSync(join(root, file), file)
      await until('both readers receive ' + file, () => readers.every(heard => heard.has(file)))
    }
  } finally {
    for (const stop of stops) stop()
    await fixture.close()
  }
  expect(fixture.release).toHaveBeenCalledTimes(2)
}, 12_000)

it.runIf(process.platform === 'linux')('keeps the outer and nested folder feeds hearing writes after the nested directory is replaced behind a backlog', async () => {
  const fixture = await watchFixture()
  const root = canonicalPath(join(fixture.root, 'workspace'))
  // Another folder feed, outside the outer one: only Parcel's one inotify queue connects them.
  const noise = canonicalPath(await realpath(await mkdtemp(join(tmpdir(), 'linux-watch-noise-'))))
  mkdirSync(root)
  // Deleting its 3000 watched directories backs up that queue, so the outer tree reads the old delete late.
  // About 9000 events: under the default 16,384-event queue. Parcel skips an overflow silently
  // (parcel-bundler/watcher#280), and nothing on this side can tell that events were dropped.
  const dirs = Array.from({ length: 3000 }, (_, i) => join(noise, 'd' + i))
  for (const dir of dirs) mkdirSync(dir)
  const heardNoise = new Set<string>()
  // One ordered log: [reader, what] with reader 0 the outer feed.
  const log: Array<[number, string]> = []
  const hear = (reader: number) => (batch: ExtensionFileChangeBatch) => {
    if (batch.kind === 'resync') log.push([reader, 'resync'])
    if (batch.kind === 'changes') for (const change of batch.changes) log.push([reader, change.path])
  }
  const heard = (reader: number, what: string, from = 0) => log.slice(from).some(([r, w]) => r === reader && w === what)
  const drain = async (marker: string) => {
    writeFileSync(join(noise, marker), marker)
    await until(`the shared queue drained (${marker})`, () => ({ noise: heardNoise.size, feeds: log.slice(-4) }), () => heardNoise.has(marker))
  }
  const stops: Array<() => void> = []
  try {
    stops.push(await watchFeed(fixture.root, fixture.root, undefined, hear(0)))
    for (const reader of [1, 2]) stops.push(await watchFeed(root, root, undefined, hear(reader)))
    stops.push(await watchFeed(noise, noise, undefined, (batch) => {
      if (batch.kind === 'changes') for (const change of batch.changes) heardNoise.add(change.path)
    }))
    for (const dir of dirs) rmdirSync(dir)
    rmdirSync(root)
    mkdirSync(root)
    await until('the nested readers resynced after the replacement', () => [1, 2].every(reader => heard(reader, 'resync')))
    // A write now can still come before Parcel watches the new directory: each nested reader hears it, or resyncs after it.
    const atOne = log.length
    writeFileSync(join(root, 'one'), 'one')
    await drain('one')
    await until('the nested readers hear the first write or resync after it', () =>
      [1, 2].every(reader => heard(reader, 'one') || heard(reader, 'resync', atOne)))
    // Long after the replacement, the new directory is watched: every feed hears the next write.
    writeFileSync(join(root, 'two'), 'two')
    await drain('two')
    await until('all three readers hear the second write', () => heard(0, 'workspace/two') && heard(1, 'two') && heard(2, 'two'))
  } finally {
    for (const stop of stops) stop()
    await fixture.close()
    await rm(noise, { recursive: true, force: true })
  }
}, 20_000)

it.runIf(process.platform === 'linux')('catches nested readers up after a write while an outer folder feed takes over', async () => {
  const fixture = await watchFixture()
  const docs = canonicalPath(join(fixture.root, 'docs'))
  mkdirSync(docs)
  const nested: string[] = [], outer: string[] = []
  const hear = (heard: string[]) => (batch: ExtensionFileChangeBatch) => {
    if (batch.kind === 'resync') heard.push('resync')
    if (batch.kind === 'changes') heard.push(...batch.changes.map(change => change.path))
  }
  const stops: Array<() => void> = []
  try {
    stops.push(await watchFeed(docs, docs, undefined, hear(nested)))
    const taking = watchFeed(fixture.root, fixture.root, undefined, hear(outer))
    writeFileSync(join(docs, 'during'), 'while the subscriptions move')
    stops.push(await taking)
    // The write may land in the gap between subscriptions; the resync after it is the catch-up.
    await until('nested reader resyncs after the move', () => nested.includes('resync'))
    writeFileSync(join(docs, 'after'), 'after the move')
    await until('both readers hear the next write', () => nested.includes('after') && outer.includes('docs/after'))
  } finally {
    for (const stop of stops) stop()
    await fixture.close()
  }
}, 12_000)
