import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileCache, createFileChunkCache } from '@gugu/core/local/files/fileSnapshots'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'gugu-cache-characterisation-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const fixture = Buffer.from('fixture bytes')
const sha = createHash('sha256').update(fixture).digest('hex')

describe('private file cache', () => {
  it('shares one fill among concurrent reads and holds both copies until they are disposed', async () => {
    const source = join(root, 'fixture.txt')
    await writeFile(source, fixture)
    const cache = createFileCache(join(root, 'cache'))
    const started = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<void>()
    const fill = vi.fn(async () => {
      started.resolve()
      await pending.promise
      await cache.place(sha, 'fixture.txt', source)
    })

    const first = cache.read(sha, fill)
    await started.promise
    const second = cache.read(sha, fill)
    pending.resolve()
    const [one, two] = await Promise.all([first, second])
    if (!one || !two) throw new Error('Expected two held snapshots')
    try {
      expect(fill).toHaveBeenCalledTimes(1)
      expect(two.path).toBe(one.path)
      await one.dispose()
      await one.dispose()
      expect(Buffer.from(await two.read(0, two.size))).toEqual(fixture)
    } finally {
      await Promise.all([one.dispose(), two.dispose()])
      await cache.idle()
    }
  })

  it('lets another reader fill a missing copy after a failed writer', async () => {
    const source = join(root, 'fixture.txt')
    await writeFile(source, fixture)
    const cache = createFileCache(join(root, 'cache'))
    const started = Promise.withResolvers<void>()
    const failing = Promise.withResolvers<void>()
    const reason = new Error('fixture fill failure')

    const first = cache.read(sha, async () => { started.resolve(); await failing.promise })
    const firstOutcome = expect(first).rejects.toBe(reason)
    await started.promise
    const fill = vi.fn(() => cache.place(sha, 'fixture.txt', source))
    const second = cache.read(sha, fill)
    failing.reject(reason)
    await firstOutcome
    const bytes = await second
    if (!bytes) throw new Error('Expected the replacement snapshot')
    try {
      expect(fill).toHaveBeenCalledTimes(1)
      expect(Buffer.from(await bytes.read(0, bytes.size))).toEqual(fixture)
    } finally {
      await bytes.dispose()
      await cache.idle()
    }
  })
})

describe('resumable chunk cache', () => {
  it('keeps identical concurrent writes, rejects a conflicting write and hands the complete file over once', async () => {
    const cache = createFileChunkCache(root)
    const key = 'a'.repeat(32)
    try {
      if (!cache.rest || !cache.take) throw new Error('Expected a resumable chunk cache')
      await Promise.all([cache.put(key, 0, fixture), cache.put(key, 0, fixture)])
      await expect(cache.put(key, 0, Buffer.from('other bytes!!'))).rejects.toThrow('Cached file chunk')
      await expect(cache.take(key, 2)).resolves.toBeNull()
      await cache.rest(key)
      expect(Buffer.from((await cache.get(key, 0)) ?? [])).toEqual(fixture)

      const moved = await cache.take(key, 1)
      if (!moved) throw new Error('Expected the cached file')
      await expect(readFile(moved)).resolves.toEqual(fixture)
      await expect(cache.take(key, 1)).resolves.toBeNull()
      await expect(cache.get(key, 0)).resolves.toBeNull()
    } finally {
      await cache.clear(key)
    }
  })
})
