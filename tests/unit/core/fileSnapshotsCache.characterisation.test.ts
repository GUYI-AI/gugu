import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileCache, createFileChunkCache, createFileSaver, writeFileHandle } from '@gugu/core/local/files/fileSnapshots'
import type { FileContext, FileHandle, FileProviders, FileRevision } from '@gugu/core/shared/fileResolver'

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

describe('atomic writes keep final and temporary file names separate', () => {
  const boundaryNames = ['汉'.repeat(80) + '.txt', 'a'.repeat(247) + '.txt', 'aa' + '汉'.repeat(83) + '.txt']
  const context: FileContext = { ref: { item_id: 'fixture' }, actor: { accountId: 'reader', actorId: 'reader' } }
  const revision = (file_name: string): FileRevision => ({
    source: 'managed-object', item_id: 'fixture', file_name, content_type: 'text/plain', size_bytes: fixture.length, sha256: sha,
  })

  it.each(boundaryNames.map((name) => [Buffer.byteLength(name), name] as const))('writes a %i-byte original name with its pinned digest', async (_length, name) => {
    const file: FileHandle = {
      status: 'ready', purpose: 'file', reader: context.actor, revision: revision(name),
      read: async () => fixture, async *stream() { yield fixture }, dispose: async () => undefined,
    }
    const path = join(root, name)
    await expect(writeFileHandle(file, path)).resolves.toMatchObject({ file_name: name, file_path: path, sha256: sha })
    expect(createHash('sha256').update(await readFile(path)).digest('hex')).toBe(sha)
    expect(await readdir(root)).toEqual([name])
  })

  it('places a file into the store through a UUID-only sibling before publishing its portable name', async () => {
    const directory = join(root, 'store')
    const name = boundaryNames[2]!
    const staging = vi.fn()
    const providers: FileProviders = {
      local: async () => null, ssh: async () => null,
      metadata: async () => { throw new Error('Unexpected metadata lookup') },
      managed: async () => { throw new Error('Unexpected managed read') },
      download: async (_revision, _context, sink) => {
        await sink.write(fixture)
        const bytes = await sink.commit()
        staging(await readdir(join(directory, sha.slice(0, 32))))
        return bytes
      },
    }
    const saved = await createFileSaver(providers)(revision(name), context, directory, name, true)
    expect(staging).toHaveBeenCalledExactlyOnceWith([expect.stringMatching(/^[a-f0-9-]{36}\.part$/)])
    expect(saved).toMatchObject({ file_name: name, sha256: sha, read_only: true })
    expect(await readFile(saved.file_path)).toEqual(fixture)
    expect(await readdir(dirname(saved.file_path))).toEqual([basename(saved.file_path)])
  })
})
