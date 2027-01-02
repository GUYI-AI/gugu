import type { Keeping } from '../../../../apps/desktop/shared/keeping'
import { createHash } from 'node:crypto'
// Arrange filesystem failures and order real operations without timers.
const leave = {} as Keeping
const fsHooks = vi.hoisted(() => ({} as {
  link?: (from: string, to: string) => Promise<void>
  rename?: (from: string, to: string) => Promise<void>
  rm?: typeof import('node:fs/promises').rm
  realpath?: (file: string) => Promise<string>
  platform?: NodeJS.Platform
  listing?: { dir: string; sampled?: Promise<unknown>; release: () => Promise<void> }
}))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs,
    link: (from: string, to: string) => (fsHooks.link ?? fs.link)(from, to),
    rename: (from: string, to: string) => (fsHooks.rename ?? fs.rename)(from, to),
    stat: (...args: Parameters<typeof fs.stat>) => {
      const read = fs.stat(...args)
      if (fsHooks.listing && args[0] === fsHooks.listing.dir) fsHooks.listing.sampled = read
      return read
    },
    readdir: async (...args: Parameters<typeof fs.readdir>) => {
      const entries = await fs.readdir(...args)
      const listing = fsHooks.listing
      if (listing && args[0] === listing.dir) {
        await listing.sampled // If a stat raced the listing, let it finish before the release.
        await listing.release()
      }
      return entries
    },
    rm: (...args: Parameters<typeof fs.rm>) => (fsHooks.rm ?? fs.rm)(...args),
    realpath: (...args: Parameters<typeof fs.realpath>) => fsHooks.realpath ? fsHooks.realpath(String(args[0])) : fs.realpath(...args),
    __actualRename: fs.rename, __actualLink: fs.link, __actualRm: fs.rm, __actualRealpath: fs.realpath }
})
import { chmod, lstat, mkdtemp, mkdir, open, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>()
  return { ...os, platform: () => fsHooks.platform ?? os.platform() }
})
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileResolver, FileIntegrityError, FileReadRevokedError, isFileReadRefusal, MissingFileObjectError, type FileMetadata, type FileProviders, type FileRevision } from '../../../../packages/core/src/shared/fileResolver'
import { copyVerifiedFile } from '../../../../packages/core/src/shared/fileDigest'
import { createFileCache, createFileChunkCache, createFileSink, createNodeFileResolver, fileOriginPath, localCopy, recordFileOrigin, saveFileHandle, saveToFileStore, storeFileBytes } from '@gugu/core/local/files/fileSnapshots'
import { acquireStateLock } from '@gugu/core/local/state/fileLocks'
import { PRIVATE_PERMISSION_STATE_REFUSAL } from '@gugu/core/local/state/agentFileBoundary'
import { privateServicePermissionDirectory } from '@gugu/core/local/state/protectedPrivateStorage'
import { createProjectFileReader, localProjectFileProvider, openProjectFileSource } from '../../../../apps/desktop/electron/projectFileHost'
import { ownSshFileProvider } from '../../../../apps/desktop/electron/projectFileSsh'
import { savedCopy } from '../../../../apps/desktop/electron/openedFile'
import { createDesktopFileAccess } from '../../../../apps/desktop/electron/desktopFileAccess'
import { deviceFile, writeDeviceIdCache } from '@gugu/core/cloud/deviceRuntime'
import type { SettingsTableClient } from '@gugu/core/cloud/userSettings'
import { findProjectFileByName, readProjectFile, rememberProjectFile } from '../../../../apps/desktop/electron/heldFileRecords'

const { __actualRename: actualRename, __actualLink: actualLink, __actualRm: actualRm, __actualRealpath: actualRealpath } = await import('node:fs/promises') as unknown as { __actualLink: typeof import('node:fs/promises').link; __actualRm: typeof rm; __actualRename: (from: string, to: string) => Promise<void>; __actualRealpath: (file: string) => Promise<string> }
let home: string, root: string, tempRoot: string, env: NodeJS.ProcessEnv
let accountId: string, revision: FileRevision
const bytes = Buffer.alloc(700_001, 83)
const ref = { item_id: 'item' }
/** The database's record of the file is the one publication cached. */
const dbRecord = async () => revision
const actor = { accountId: 'owner', actorId: 'owner' }
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const identity = async () => ({ accountId, deviceId: 'host-device' })
/** This device's own store: the fixture's file is in its project's root (`host_root`), not here. */
const store = async () => join(home, 'project-files')
const reader = () => createProjectFileReader({ identity, store, accountEnv: () => env, later: dbRecord })
const heldFiles = () => join(home, 'held-files.json')
/** A desktop that never sends in this test: its settings are never read. */
const noSettings = () => { throw new Error('Settings must remain unread') }
/** The account's settings row as the identity schema answers it, read once per send (`reads`). */
function settingsRow(config: () => Record<string, unknown> | null) {
  const reads = vi.fn((_accessToken: string) => {})
  const client = (accessToken: string) => {
    reads(accessToken)
    const row = config()
    const read = { maybeSingle: async () => ({ data: row && { scope: 'user', config: row, updated_at: '2026-12-02T00:00:00Z' }, error: null }) }
    return { from: () => ({ select: () => ({ eq: () => ({ eq: () => read }) }) }) } as unknown as SettingsTableClient
  }
  return { client, reads }
}

// A save reads through the chunk cache (so a save that dies resumes); a finished or refused save leaves no chunks behind.
const chunksLeft = () => readdir(tempRoot).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })

/** A sha's folder name in the file store and the file cache. */
const folder = (sha256: string) => sha256.slice(0, 32)

describe('downloads consume one file and leave no cached chunks behind', () => {
  const remote = (content: Uint8Array = bytes) => {
    const stored = { ...revision, source: 'managed-object' as const }
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/file-resolve')) return Response.json({ status: 'ready', ...stored })
      if (String(url).endsWith('/file-download')) return Response.json({ status: 'ready', url: 'https://objects.invalid/file', size_bytes: stored.size_bytes, sha256: stored.sha256, download_id: 'download' })
      if (String(url) === 'https://objects.invalid/file') {
        const range = new Headers(init?.headers).get('range')
        const from = range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0
        if (!Number.isSafeInteger(from) || from < 0 || from >= content.length) return new Response(null, { status: 416 })
        return new Response(content.subarray(from) as Uint8Array<ArrayBuffer>, {
          status: range ? 206 : 200,
          headers: range ? { 'content-range': `bytes ${from}-${content.length - 1}/${content.length}` } : {},
        })
      }
      throw new Error('Unexpected file request')
    })
    return { resolve: createNodeFileResolver(tempRoot, async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'test', fetch: fetcher as typeof fetch })), fetcher }
  }
  it('two agents saving one new file into the store both succeed, and no private name is left', async () => {
    const { resolve } = remote()
    const save = async () => {
      const file = await resolve(ref, actor)
      if (file.status !== 'ready') throw new Error(file.status)
      return saveToFileStore(file, home, 'report.bin')
    }
    const [a, b] = await Promise.all([save(), save()])
    expect(a.file_path).toBe(b.file_path)
    expect(await readdir(join(home, 'file-store', folder(revision.sha256!)))).toEqual(['report.bin'])
    expect(digest(await readFile(a.file_path))).toBe(revision.sha256)
  })
  it('stores one sha once: read-only, a second name is the same bytes, and a changed file is fetched again', async () => {
    const { resolve, fetcher } = remote()
    const store = join(home, 'file-store')
    const saveAs = async (name: string) => {
      const file = await resolve(ref, actor)
      if (file.status !== 'ready') throw new Error(file.status)
      return saveToFileStore(file, home, name)
    }
    const first = await saveAs('report.bin')
    const second = await saveAs('renamed.bin')
    expect(fetcher.mock.calls.filter(([url]) => String(url) === 'https://objects.invalid/file')).toHaveLength(1)
    const [a, b] = await Promise.all([stat(first.file_path), stat(second.file_path)])
    expect(a.ino).toBe(b.ino)
    expect(a.mode & 0o777).toBe(0o444)
    expect(await readdir(join(store, folder(revision.sha256!)))).toEqual(['renamed.bin', 'report.bin'])
    expect(first.read_only).toBe(true)
    // An agent that forced a write changes both names, they are one file. Neither is handed out as these bytes, and the
    // edit is kept, moved aside.
    await chmod(first.file_path, 0o644)
    const edit = Buffer.alloc(bytes.length, 1)
    await writeFile(first.file_path, edit)
    const healed = await saveAs('report.bin')
    expect(digest(await readFile(healed.file_path))).toBe(revision.sha256)
    expect((await stat(healed.file_path)).mode & 0o777).toBe(0o444)
    expect(await readdir(join(store, folder(revision.sha256!)))).toEqual(['report.bin'])
    const aside = await readdir(join(store, '.changed'))
    expect(aside).toHaveLength(2)
    const kept = await Promise.all(aside.map(async id => { const [name] = await readdir(join(store, '.changed', id)); return readFile(join(store, '.changed', id, name!)) }))
    for (const file of kept) expect(file.equals(edit)).toBe(true)
  })
  it('a second name is its own stored copy where hard links are unavailable', async () => {
    const { resolve } = remote()
    fsHooks.link = async () => { throw Object.assign(new Error('no links'), { code: 'EPERM' }) }
    const saveAs = async (name: string) => {
      const file = await resolve(ref, actor)
      if (file.status !== 'ready') throw new Error(file.status)
      return saveToFileStore(file, home, name)
    }
    const [a, b] = [await saveAs('one.bin'), await saveAs('two.bin')]
    const [x, y] = await Promise.all([stat(a.file_path), stat(b.file_path)])
    expect(x.ino).not.toBe(y.ino)
    expect([x.mode & 0o777, y.mode & 0o777]).toEqual([0o444, 0o444])
    expect(digest(await readFile(b.file_path))).toBe(revision.sha256)
    expect((await readdir(join(home, 'file-store', folder(revision.sha256!)))).sort()).toEqual(['one.bin', 'two.bin'])
  })
  it('where hard links are unavailable and another save got there first, the rename refused onto it is still a success', async () => {
    const { resolve } = remote()
    const path = join(home, 'file-store', folder(revision.sha256!), 'report.bin')
    fsHooks.link = async () => { throw Object.assign(new Error('no links'), { code: 'EPERM' }) }
    fsHooks.rename = async (from, to) => {
      if (to !== path) return actualRename(from, to)
      await writeFile(path, bytes)
      throw Object.assign(new Error('read-only target'), { code: 'EPERM' })
    }
    const file = await resolve(ref, actor)
    if (file.status !== 'ready') throw new Error(file.status)
    const saved = await saveToFileStore(file, home, 'report.bin')
    expect(digest(await readFile(saved.file_path))).toBe(revision.sha256)
    expect((await stat(saved.file_path)).mode & 0o777).toBe(0o444)
    expect(await readdir(join(home, 'file-store', folder(revision.sha256!)))).toEqual(['report.bin'])
  })
  const savedTo = async (resolve: ReturnType<typeof remote>['resolve'], name: string) => {
    const file = await resolve(ref, actor)
    if (file.status !== 'ready') throw new Error(file.status)
    return saveToFileStore(file, home, name)
  }
  const asideFiles = async () => {
    const root = join(home, 'file-store', '.changed')
    return Promise.all((await readdir(root)).map(async id => readFile(join(root, id, (await readdir(join(root, id)))[0]!))))
  }
  it.each([['a link', 'EEXIST'], ['a rename, without hard links', 'EPERM']])('a changed file that appears at the name while it saves is moved aside by %s', async (_, code) => {
    const { resolve } = remote()
    const edit = Buffer.alloc(bytes.length, 1)
    fsHooks.link = async (_from, to) => {
      if (code === 'EEXIST') delete fsHooks.link
      await writeFile(to, edit)
      throw Object.assign(new Error('link'), { code })
    }
    const saved = await savedTo(resolve, 'report.bin')
    expect(digest(await readFile(saved.file_path))).toBe(revision.sha256)
    expect((await stat(saved.file_path)).mode & 0o777).toBe(0o444)
    const aside = await asideFiles()
    expect(aside).toHaveLength(1)
    expect(aside[0]!.equals(edit)).toBe(true)
  })
  it('where hard links are unavailable and another save already finished this name, the save succeeds on its file', async () => {
    const { resolve } = remote()
    fsHooks.link = async (_from, to) => {
      await writeFile(to, bytes)
      throw Object.assign(new Error('no links'), { code: 'EPERM' })
    }
    const saved = await savedTo(resolve, 'report.bin')
    expect(digest(await readFile(saved.file_path))).toBe(revision.sha256)
    expect((await stat(saved.file_path)).mode & 0o777).toBe(0o444)
    expect(await readdir(dirname(saved.file_path))).toEqual(['report.bin'])
    expect(await stat(join(home, 'file-store', '.changed')).catch(() => null)).toBeNull()
  })
  it('a changed name that cannot move holds back only its own hand-out', async () => {
    const { resolve } = remote()
    const first = await savedTo(resolve, 'report.bin')
    const locked = await savedTo(resolve, 'locked.bin')
    await chmod(first.file_path, 0o644)
    await writeFile(first.file_path, Buffer.alloc(bytes.length, 1))
    fsHooks.rename = async (from, to) => {
      if (from === locked.file_path) throw Object.assign(new Error('open elsewhere'), { code: 'EBUSY' })
      return actualRename(from, to)
    }
    expect(digest(await readFile((await savedTo(resolve, 'report.bin')).file_path))).toBe(revision.sha256)
    expect((await readdir(dirname(locked.file_path))).sort()).toEqual(['locked.bin', 'report.bin'])
    await expect(savedTo(resolve, 'locked.bin')).rejects.toThrow('open elsewhere')
  })
  it('hands out a name read-only again when only its flag was cleared', async () => {
    const { resolve } = remote()
    const first = await savedTo(resolve, 'report.bin')
    await chmod(first.file_path, 0o644)
    expect((await stat((await savedTo(resolve, 'report.bin')).file_path)).mode & 0o777).toBe(0o444)
    await chmod(first.file_path, 0o644)
    const second = await savedTo(resolve, 'renamed.bin')
    expect((await stat(second.file_path)).mode & 0o777).toBe(0o444)
    expect((await stat(second.file_path)).ino).toBe((await stat(first.file_path)).ino)
  })
  it('writes one authenticated destination, reuses its verified digest, and leaves no remote-files chunks or snapshot', async () => {
    const { resolve, fetcher } = remote()
    const save = async () => {
      const file = await resolve(ref, actor)
      if (file.status !== 'ready') throw new Error('Missing fixture')
      return saveFileHandle(file, join(home, 'attachments'), 'file.bin')
    }
    const [first, concurrent] = await Promise.all([save(), save()])
    expect(first.file_path).toBe(concurrent.file_path)
    expect(await readFile(first.file_path)).toEqual(bytes)
    expect(await readdir(join(home, 'attachments', folder(revision.sha256!)))).toEqual(['file.bin'])
    expect(await chunksLeft()).toEqual([])
    const gets = fetcher.mock.calls.filter(([url]) => String(url) === 'https://objects.invalid/file').length
    await save()
    expect(fetcher.mock.calls.filter(([url]) => String(url) === 'https://objects.invalid/file')).toHaveLength(gets)
  })
  it('a concurrent save reads a cached prefix and requests only the remaining range', async () => {
    const { resolve, fetcher } = remote()
    const serve = fetcher.getMockImplementation()!
    await mkdir(tempRoot, { recursive: true })
    const cacheRoot = await realpath(tempRoot)
    const cached = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
    const ranges: string[] = []
    let resolves = 0, objects = 0
    // Hold the first stream's tail until the second save has inspected the shared cached prefix (its first chunk recorded).
    const recorded = async () => {
      for (const name of await readdir(cacheRoot)) if (name.startsWith('open-') && (await readFile(join(cacheRoot, name, 'done'), 'utf8').catch(() => '')).startsWith('0 ')) return true
      return false
    }
    void vi.waitFor(async () => { if (!await recorded()) throw new Error('not yet') }, { timeout: 5000, interval: 5 }).then(() => cached.resolve())
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/file-resolve') && ++resolves === 2) await cached.promise
      if (String(url) === 'https://objects.invalid/file') {
        const range = new Headers(init?.headers).get('range')
        if (range) ranges.push(range)
        if (++objects === 1) return new Response(new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(bytes.subarray(0, 512 * 1024)) },
          async pull(controller) { await resume.promise; controller.enqueue(bytes.subarray(512 * 1024)); controller.close() },
        }))
        resume.resolve()
      }
      return serve(url, init)
    })
    const save = async () => {
      const file = await resolve(ref, actor)
      if (file.status !== 'ready') throw new Error('Missing fixture')
      return saveFileHandle(file, join(home, 'attachments'), 'file.bin')
    }
    try {
      const [first, concurrent] = await Promise.all([save(), save()])
      expect(ranges).toEqual(['bytes=524288-'])
      expect(first.file_path).toBe(concurrent.file_path)
      expect(await readFile(first.file_path)).toEqual(bytes)
      expect(await chunksLeft()).toEqual([])
    } finally { resume.resolve() }
  })
  it('a save stopped halfway resumes from its cached chunks: the next call asks only for the rest', async () => {
    const big = Uint8Array.from({ length: 3 * 512 * 1024 + 7 }, (_, i) => i % 251)
    const stored = { ...revision, source: 'managed-object' as const, size_bytes: big.length, sha256: digest(big) }
    const ranges: number[] = []
    const stop = new AbortController()
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/file-resolve')) return Response.json({ status: 'ready', ...stored })
      if (String(url).endsWith('/file-download')) return Response.json({ status: 'ready', url: 'https://objects.invalid/big', size_bytes: big.length, sha256: stored.sha256, download_id: 'download' })
      if (String(url) !== 'https://objects.invalid/big') throw new Error('Unexpected file request')
      const from = Number(/bytes=(\d+)-/.exec(new Headers(init?.headers).get('range') ?? '')?.[1] ?? 0)
      ranges.push(from)
      // One chunk per read. The first save stops when it asks for its third chunk (the process stops): by then the first
      // two are cached. A later save is served in full.
      const firstSave = ranges.length === 1
      let at = from
      const body = new ReadableStream<Uint8Array>({ pull(controller) {
        if (at >= big.length) { controller.close(); return }
        if (firstSave && at >= 2 * 512 * 1024) { stop.abort(); return new Promise<void>(() => {}) }
        controller.enqueue(big.slice(at, at + 512 * 1024)); at += 512 * 1024
      } }, { highWaterMark: 0 })
      return new Response(body, from ? { status: 206, headers: { 'content-range': `bytes ${from}-${big.length - 1}/${big.length}` } } : { status: 200 })
    })
    const resolve = createNodeFileResolver(tempRoot, async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'test', fetch: fetcher as typeof fetch }))
    const first = await resolve(ref, actor, { signal: stop.signal })
    if (first.status !== 'ready') throw new Error('Missing fixture')
    await expect(saveToFileStore(first, home, 'big.bin')).rejects.toThrow()
    expect((await chunksLeft()).length).toBeGreaterThan(0)
    const second = await resolve(ref, actor)
    if (second.status !== 'ready') throw new Error('Missing fixture')
    const saved = await saveToFileStore(second, home, 'big.bin')
    expect(digest(await readFile(saved.file_path))).toBe(stored.sha256)
    expect(ranges).toEqual([0, 2 * 512 * 1024])
    expect(await chunksLeft()).toEqual([])
  })
  it('a large file read on three connections is written once: the saved file is the chunk file itself, moved', async () => {
    const large = Uint8Array.from({ length: 17 * 1024 * 1024 + 11 }, (_, i) => (i * 31) % 251)
    const stored = { ...revision, source: 'managed-object' as const, size_bytes: large.length, sha256: digest(large) }
    const asked: string[] = [], moved: number[] = []
    fsHooks.rename = async (from, to) => { if (from.endsWith('.taken')) moved.push((await stat(from)).ino); return actualRename(from, to) }
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/file-resolve')) return Response.json({ status: 'ready', ...stored })
      if (String(url).endsWith('/file-download')) return Response.json({ status: 'ready', url: 'https://objects.invalid/large', size_bytes: large.length, sha256: stored.sha256, download_id: 'download' })
      const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(new Headers(init?.headers).get('range') ?? '')!
      asked.push(`${from}-${to}`)
      const end = to ? Number(to) : large.length - 1
      return new Response(large.subarray(Number(from), end + 1) as Uint8Array<ArrayBuffer>, { status: 206, headers: { 'content-range': `bytes ${from}-${end}/${large.length}` } })
    })
    const resolve = createNodeFileResolver(tempRoot, async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'test', fetch: fetcher as typeof fetch }))
    const file = await resolve(ref, actor)
    if (file.status !== 'ready') throw new Error('Missing fixture')
    const saved = await saveToFileStore(file, home, 'large.bin')
    expect(digest(await readFile(saved.file_path))).toBe(stored.sha256)
    expect(asked).toHaveLength(3)
    // The chunk file itself went into place, not a second write of its bytes; and it is the store's alone.
    const kept = await stat(saved.file_path)
    expect([moved, kept.nlink]).toEqual([[kept.ino], 1])
    expect(await chunksLeft()).toEqual([])
  })
  it('does not ask again when the account\'s download quota is used up', async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/file-resolve')) return Response.json({ status: 'ready', ...revision, source: 'managed-object' })
      if (String(url).endsWith('/file-download')) return Response.json({ error: 'account_download_full', message: 'File transfer account download quota is exhausted' }, { status: 429 })
      throw new Error('Unexpected file request')
    })
    const resolve = createNodeFileResolver(tempRoot, async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'test', fetch: fetcher as typeof fetch }))
    const file = await resolve(ref, actor)
    if (file.status !== 'ready') throw new Error('Missing fixture')
    await expect(saveFileHandle(file, join(home, 'attachments'), 'file.bin')).rejects.toMatchObject({ status: 429, code: 'account_download_full' })
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/file-download'))).toHaveLength(1)
  })
  it('removes the partial on a digest mismatch and never publishes corrupted content', async () => {
    const { resolve } = remote(Buffer.alloc(bytes.length, 9))
    const file = await resolve(ref, actor)
    if (file.status !== 'ready') throw new Error('Missing fixture')
    await expect(saveFileHandle(file, join(home, 'attachments'), 'file.bin')).rejects.toThrow('SHA-256')
    expect(await stat(join(home, 'attachments', folder(revision.sha256!))).catch(() => null)).toBeNull()
    expect(await chunksLeft()).toEqual([])
  })

  /** A file kept on a device this reader cannot read it on: the server answers the ask (`file_upload_request`) with `asked`. */
  const keptElsewhere = (asked: Record<string, unknown>) => {
    const kept = { ...revision, host_label: 'Studio', host_online: true }, stored = { ...revision, source: 'managed-object' as const }
    const routes: string[] = []
    let uploaded = false
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const route = String(url).split('/').at(-1)!
      routes.push(route)
      if (route === 'file-resolve') return Response.json({ status: 'ready', ...(uploaded ? stored : kept) })
      if (route === 'file_upload_request') {
        expect(String(url)).toBe('https://files.invalid/rest/v1/rpc/file_upload_request')
        expect(new Headers(init?.headers).get('content-profile')).toBe('chat')
        expect(JSON.parse(String(init?.body))).toEqual({ p_ref: ref, p_as: 'someone' })
        // The holder's upload lands while the reader waits: the server names the file as a stored object from now on.
        uploaded = asked.status === 'requested'
        return Response.json(asked)
      }
      if (route === 'file-download') return Response.json({ status: 'ready', url: 'https://objects.invalid/file', size_bytes: stored.size_bytes, sha256: stored.sha256, download_id: 'download' })
      if (String(url) === 'https://objects.invalid/file') return new Response(bytes)
      throw new Error(`Unexpected file request ${url}`)
    })
    const resolve = createNodeFileResolver(tempRoot, async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'test', fetch: fetcher as typeof fetch }))
    return { resolve: () => resolve(ref, { accountId: 'someone', actorId: 'someone' }), routes }
  }
  it('a file kept on a device this reader cannot reach is asked for once, then read as the object its device stored', async () => {
    const { resolve, routes } = keptElsewhere({ status: 'requested' })
    const file = await resolve()
    if (file.status !== 'ready') throw new Error('Missing fixture')
    const saved = await saveFileHandle(file, join(home, 'attachments'), 'file.bin')
    expect(digest(await readFile(saved.file_path))).toBe(revision.sha256)
    expect(routes.filter(route => route === 'file_upload_request')).toHaveLength(1)
    expect(routes.indexOf('file-download')).toBeGreaterThan(routes.indexOf('file_upload_request'))
    expect(await chunksLeft()).toEqual([])
  })
  it('a file too large to upload is refused loudly with the server\'s code, and nothing is read', async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      const route = String(url).split('/').at(-1)!
      if (route === 'file-resolve') return Response.json({ status: 'ready', ...revision })
      if (route === 'file_upload_request') return Response.json({ code: 'P0001', message: 'File is 700001 bytes; an upload carries at most 1024 bytes', hint: 'file_transfer_too_large' }, { status: 400 })
      throw new Error(`Unexpected file request ${url}`)
    })
    const resolve = createNodeFileResolver(tempRoot, async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'test', fetch: fetcher as typeof fetch }))
    const file = await resolve(ref, { accountId: 'someone', actorId: 'someone' })
    if (file.status !== 'ready') throw new Error('Missing fixture')
    await expect(saveFileHandle(file, join(home, 'attachments'), 'file.bin')).rejects.toMatchObject({ code: 'file_transfer_too_large', message: 'File is 700001 bytes; an upload carries at most 1024 bytes' })
    expect(fetcher.mock.calls.map(([url]) => String(url).split('/').at(-1))).not.toContain('file-download')
  })
  it('a file kept on a device that is offline is said so, naming the device, and nothing is read', async () => {
    const { resolve, routes } = keptElsewhere({ status: 'offline', host_label: 'Studio' })
    const file = await resolve()
    if (file.status !== 'ready') throw new Error('Missing fixture')
    await expect(saveFileHandle(file, join(home, 'attachments'), 'file.bin')).rejects.toMatchObject({ message: 'The file is on Studio, which is offline.', code: 'host_offline' })
    expect(routes).not.toContain('file-download')
    expect(await stat(join(home, 'attachments', folder(revision.sha256!))).catch(() => null)).toBeNull()
  })

  it('removes the partial when cancellation arrives during the object read', async () => {
    const controller = new AbortController(), stored = { ...revision, source: 'managed-object' as const }
    const resolve = createNodeFileResolver(tempRoot, async () => ({ supabaseUrl: 'https://files.invalid', anonKey: 'public', token: 'test',
      fetch: async url => {
        if (String(url).endsWith('/file-resolve')) return Response.json({ status: 'ready', ...stored })
        if (String(url).endsWith('/file-download')) return Response.json({ status: 'ready', url: 'https://objects.invalid/file', size_bytes: stored.size_bytes, sha256: stored.sha256, download_id: 'download' })
        return new Response(new ReadableStream({ pull(stream) { controller.abort(new Error('cancelled')); stream.enqueue(bytes); stream.close() } }))
      } }))
    const file = await resolve(ref, actor, { signal: controller.signal })
    if (file.status !== 'ready') throw new Error('Missing fixture')
    await expect(saveFileHandle(file, join(home, 'attachments'), 'file.bin')).rejects.toThrow('cancelled')
    expect(await stat(join(home, 'attachments', folder(revision.sha256!))).catch(() => null)).toBeNull()
  })
})
beforeEach(async () => {
  delete fsHooks.link; delete fsHooks.rename; delete fsHooks.platform; delete fsHooks.rm; delete fsHooks.realpath; delete fsHooks.listing
  home = await mkdtemp(join(await realpath(tmpdir()), 'gugu-project-file-access-'))
  root = join(home, 'project'); tempRoot = join(home, 'snapshots')
  env = { GUGU_HOME: home }; accountId = 'owner'
  await mkdir(root); await writeFile(join(root, 'file.bin'), bytes)
  revision = { source: 'local', item_id: 'item', chat_id: 'group', file_name: 'file.bin', content_type: 'application/octet-stream', size_bytes: bytes.length, sha256: digest(bytes), host_account_id: 'owner', host_device_id: 'host-device', host_project_id: 'project', host_root: root, relative_path: 'file.bin' }
  await rememberProjectFile(revision, 'owner', env)
})
afterEach(async () => {
  const path = home
  console.log('Removing own project file fixture:', path)
  if (!path.startsWith(join(await realpath(tmpdir()), 'gugu-project-file-access-'))) throw Error('Unexpected fixture path')
  await rm(path, { recursive: true, force: true })
})

describe('this device\'s held file records', () => {
  it('partitions account and device, and keep no project or group: a file is where its record says', async () => {
    expect(await readProjectFile(ref, 'owner', 'host-device', env)).toEqual(revision)
    for (const [owner, device] of [['other', 'host-device'], ['owner', 'other-device']] as const) {
      expect(await readProjectFile(ref, owner, device, env)).toBeNull()
    }
    expect(JSON.parse(await readFile(heldFiles(), 'utf8'))).toEqual({ owner: { item: revision } })
    await expect(stat(join(home, 'taskpage-project-groups.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each(['{"owner":', 'null', '[]', 'false'])('rebuilds a damaged index (%j) from the database and caches its answer', async damaged => {
    await writeFile(heldFiles(), damaged)
    const lookup = vi.fn(dbRecord)
    expect(await readProjectFile(ref, 'owner', 'host-device', env, lookup)).toEqual(revision)
    expect(lookup).toHaveBeenCalledExactlyOnceWith(ref)
    expect(await readProjectFile(ref, 'owner', 'host-device', env)).toEqual(revision)
  })
  it('does not invent a workspace path or rewrite a broken index on a local read', async () => {
    await writeFile(heldFiles(), '{')
    expect(await findProjectFileByName('group', 'file.bin', 'owner', 'host-device', env)).toBeNull()
    expect(await readProjectFile(ref, 'owner', 'host-device', env)).toBeNull()
    expect(await readFile(heldFiles(), 'utf8')).toBe('{')
  })
  it('keeps both publications when concurrent writers find a broken index', async () => {
    await writeFile(heldFiles(), '{')
    const other = { ...revision, item_id: 'other' }
    await Promise.all([rememberProjectFile(revision, 'owner', env), rememberProjectFile(other, 'owner', env)])
    expect(JSON.parse(await readFile(heldFiles(), 'utf8'))).toEqual({ owner: { item: revision, other } })
  })
  it('does not treat a filesystem read error as a cache miss', async () => {
    await rm(heldFiles())
    await mkdir(heldFiles())
    const lookup = vi.fn(dbRecord)
    await expect(readProjectFile(ref, 'owner', 'host-device', env, lookup)).rejects.toThrow('unreadable')
    expect(lookup).not.toHaveBeenCalled()
    await expect(rememberProjectFile(revision, 'owner', env)).rejects.toThrow('unreadable')
    expect((await stat(heldFiles())).isDirectory()).toBe(true)
  })
  it('serializes concurrent cache writes', async () => {
    await Promise.all(Array.from({ length: 4 }, (_, n) => rememberProjectFile({ ...revision, item_id: `item-${n}` }, 'owner', env)))
    for (let n = 0; n < 4; n++) expect(await readProjectFile({ item_id: `item-${n}` }, 'owner', 'host-device', env)).not.toBeNull()
  })
  it.each(['../secret', '/absolute', 'file/../secret', 'C:\\secret', 'a\u0000b'])('rejects unsafe path %j at publication and cache read', async relative_path => {
    await expect(rememberProjectFile({ ...revision, relative_path }, 'owner', env)).rejects.toThrow()
    const records = JSON.parse(await readFile(heldFiles(), 'utf8'))
    records.owner.item.relative_path = relative_path
    await writeFile(heldFiles(), JSON.stringify(records))
    await expect(readProjectFile(ref, 'owner', 'host-device', env)).rejects.toThrow('Invalid local file revision')
  })
  it.each(['project', '../project', ''])('rejects a root that is not absolute (%j)', async host_root => {
    await expect(rememberProjectFile({ ...revision, host_root }, 'owner', env)).rejects.toThrow('Invalid local file revision')
  })
  it('a file in the device store has no root; one in a project whose root is not known is not read, said so', async () => {
    await expect(rememberProjectFile({ ...revision, host_project_id: 'device-store' }, 'owner', env)).rejects.toThrow('Invalid local file revision')
    revision = { ...revision, host_root: null }
    await expect(reader()({ ref, offset: 0, length: 0 }, 'owner')).rejects.toThrow('root of this file\'s project on this device is not known')
  })
  it('does not admit a foreign-owner revision or one of no chat', async () => {
    await expect(rememberProjectFile({ ...revision, host_account_id: 'other' }, 'owner', env)).rejects.toThrow()
    await expect(rememberProjectFile({ ...revision, chat_id: undefined }, 'owner', env)).rejects.toThrow()
  })
})

describe('the database\'s record decides what this device holds', () => {
  it('the cache is rebuildable: without it the database\'s record answers, and is cached again', async () => {
    const record = vi.fn(async () => revision)
    expect(await readProjectFile(ref, 'owner', 'host-device', env, record)).toEqual(revision)
    expect(record).toHaveBeenCalledWith(ref)
    await rm(heldFiles())
    expect(await readProjectFile(ref, 'owner', 'host-device', env)).toBeNull()
    expect(await readProjectFile(ref, 'owner', 'host-device', env, record)).toEqual(revision)
    expect(await readProjectFile(ref, 'owner', 'host-device', env)).toEqual(revision)
    const served = await reader()({ ref, offset: 0, length: 2 }, 'owner')
    expect(Buffer.from(served.data, 'base64')).toEqual(Buffer.from([83, 83]))
  })
  // #719: a rename or move elsewhere changes no bytes; the database's record answers (with where publication put it in the
  // folder, when the cache holds the same bytes), and the bytes are read here.
  const renamed = () => ({ ...revision, file_name: 'renamed.bin' })
  it('asks the database for the file as it is now, answers with its record, and reads it here', async () => {
    const later = vi.fn(async () => renamed())
    expect(await readProjectFile(ref, 'owner', 'host-device', env, later)).toEqual(renamed())
    expect(later).toHaveBeenCalledWith({ item_id: 'item' })
    const provider = localProjectFileProvider({ identity, read: createProjectFileReader({ identity, store, accountEnv: () => env, later }), store, accountEnv: () => env })
    const file = await createFileResolver({ local: provider, metadata: async () => ({ status: 'ready' as const, revision: renamed() }), managed: later as never, ssh: later as never })(ref, actor)
    if (file.status !== 'ready') throw Error('ready expected')
    expect(file.revision).toMatchObject({ file_name: 'renamed.bin' })
    expect(await file.read(500_000, 2)).toEqual(new Uint8Array([83, 83]))
    await file.dispose()
  })
  // The machine's bytes of a sha include a file it holds: found by its record, read where it is, and only while it still holds that sha.
  it('finds a held file by its sha, read in place, and not once the file no longer holds it', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const never = vi.fn(async () => { throw Error('Network must remain unused') })
    const access = createDesktopFileAccess({ auth: async () => ({ userId: 'owner', accessToken: 'memory-only-token' }), links: () => null, tempRoot, fetch: never as typeof fetch, rpc: never as never, env, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings: noSettings })
    expect(digest(new Uint8Array(await (await access.held(revision.sha256!))!.blob.arrayBuffer()))).toBe(revision.sha256)
    expect(await access.held('f'.repeat(64))).toBeNull()
    await writeFile(join(root, 'file.bin'), Buffer.alloc(bytes.length, 9))
    expect(await access.held(revision.sha256!)).toBeNull()
    expect(never).not.toHaveBeenCalled()
  })
  it('an agent\'s download of a file this device keeps is cloned from where it is, which stays writable', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const never = vi.fn(async () => { throw Error('Network must remain unused') })
    const access = createDesktopFileAccess({ auth: async () => ({ userId: 'owner', accessToken: 'memory-only-token' }), links: () => null, tempRoot, fetch: never as typeof fetch, rpc: never as never, env, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings: noSettings })
    const file = await access.resolveAccount({ id: 'item' }, null, { localOnly: true })
    if (file?.status !== 'ready') throw Error('ready expected')
    const saved = await saveToFileStore(file, home, 'file.bin')
    expect(digest(await readFile(saved.file_path))).toBe(revision.sha256)
    expect((await stat(saved.file_path)).mode & 0o777).toBe(0o444)
    expect((await stat(join(root, 'file.bin'))).mode & 0o200).toBe(0o200)
    expect(never).not.toHaveBeenCalled()
  })
  it('the composition root asks the database for a file its records lack once, as the owner, and reads it here', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const network = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toMatch(/\/functions\/v1\/attachments\/file-resolve$/)
      const body = JSON.parse(String(init?.body))
      expect(body).toEqual({ refs: [{ item_id: 'item' }], as: 'owner' })
      return Response.json({ files: [{ ...renamed(), status: 'ready', ref: body.refs[0] }] })
    })
    await rm(heldFiles())
    const access = createDesktopFileAccess({ auth: async () => ({ userId: 'owner', accessToken: 'memory-only-token' }), links: () => null, tempRoot, fetch: network as typeof fetch, rpc: network as never, env, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings: noSettings })
    expect(await access.resolveAccount({ id: 'item' }, null, { localOnly: true }), 'a local probe never asks').toBeNull()
    const file = await access.resolveAccount({ id: 'item' }, null)
    expect(network).toHaveBeenCalledOnce()
    if (file?.status !== 'ready') throw Error('ready expected')
    expect(file.revision.file_name).toBe('renamed.bin')
    expect(await file.read(0, 2)).toEqual(new Uint8Array([83, 83]))
    await file.dispose()
  })
  it.each([
    ['another computer', { host_device_id: 'other-device' }], ['another account', { host_account_id: 'other' }],
    ['bytes in the cloud', { source: 'managed-object' }], ['another file', { item_id: 'other-item' }],
  ] as const)('refuses when the database names %s', async (_, change) => {
    expect(await readProjectFile(ref, 'owner', 'host-device', env, async () => ({ ...revision, ...change }) as FileRevision)).toBeNull()
  })
  // A project chat has no host: another member's device may write the file's next content, which it then keeps. The
  // device that kept the earlier bytes must not answer for the file with its own old bytes (native #107 cell 4).
  it('answers only while this device keeps the file as it is now', async () => {
    const elsewhere = vi.fn(async () => ({ ...revision, host_device_id: 'other-device', relative_path: 'item/file.bin', sha256: 'cd'.repeat(32), size_bytes: 74 }) as FileRevision)
    expect(await readProjectFile(ref, 'owner', 'host-device', env, elsewhere)).toBeNull()
    expect(elsewhere).toHaveBeenCalledWith({ item_id: 'item' })
    expect(await readProjectFile(ref, 'owner', 'host-device', env, async () => revision)).toEqual(revision)
    // Without a lookup only the records answer: the file as this device last kept it.
    expect(await readProjectFile(ref, 'owner', 'host-device', env)).toEqual(revision)
  })
  it('refuses a file the database does not have', async () => {
    expect(await readProjectFile(ref, 'owner', 'host-device', env, async () => null)).toBeNull()
  })
})

describe('what the window reads over the network is kept in this machine\'s file cache', () => {
  /** A cloud of managed objects by item id, and how many times each object's bytes were asked for. */
  const cloud = (files: Record<string, Uint8Array>) => {
    const revisions = Object.fromEntries(Object.entries(files).map(([id, content]): [string, FileRevision] => [id, { source: 'managed-object', item_id: id, chat_id: 'group', file_name: `${id}.bin`, content_type: 'application/octet-stream', size_bytes: content.length, sha256: digest(content) }]))
    const reads: Record<string, number> = {}, state = { status: 'ready' }
    const network = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input), body = init?.body ? JSON.parse(String(init.body)) as { ref?: { item_id: string }; refs?: { item_id: string }[] } : {}
      const row = (ref: { item_id: string }) => state.status === 'ready' ? { ...revisions[ref.item_id]!, status: 'ready' } : { status: state.status, sha256: revisions[ref.item_id]!.sha256 }
      if (url.endsWith('/file-resolve')) return Response.json(body.refs ? { files: body.refs.map(ref => ({ ...row(ref), ref })) } : row(body.ref!))
      if (url.endsWith('/file-download')) { const { size_bytes, sha256 } = revisions[body.ref!.item_id]!; return Response.json({ status: 'ready', url: `https://objects.invalid/${body.ref!.item_id}`, size_bytes, sha256, download_id: 'download' }) }
      const id = /^https:\/\/objects\.invalid\/(.+)$/.exec(url)?.[1], content = id ? files[id] : undefined
      if (!id || !content) throw new Error(`Unexpected request ${url}`)
      reads[id] = (reads[id] ?? 0) + 1
      const range = /^bytes=(\d+)-(\d*)$/.exec(new Headers(init?.headers).get('range') ?? '')
      if (!range) return new Response(content as Uint8Array<ArrayBuffer>)
      const from = Number(range[1]), to = range[2] ? Number(range[2]) : content.length - 1
      return new Response(content.subarray(from, to + 1) as Uint8Array<ArrayBuffer>, { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${content.length}` } })
    })
    const never = vi.fn(async () => { throw new Error('Unexpected request') })
    const access = createDesktopFileAccess({ auth: async () => ({ userId: 'owner', accessToken: 'memory-only-token' }), links: () => null, tempRoot, fetch: network as typeof fetch, rpc: never, env, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings: noSettings })
    const read = (id: string) => access.cloud.read(revisions[id]!, { ref: { item_id: id }, actor })
    return { access, revisions, reads, state, network, read }
  }
  const cached = () => readdir(join(home, 'file-cache')).then(names => names.sort())
  it('reads a cloud object once: a second open and a download read the cache, a cancelled save writes nothing, and a file that is gone is said so', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const content = Buffer.alloc(600_001, 7)
    const { access, revisions, reads, state, network, read } = cloud({ remote: content }), sha = revisions.remote!.sha256!
    const first = await read('remote')
    expect(digest(Buffer.concat([await first.read(0, 524_288), await first.read(524_288, first.size - 524_288)]))).toBe(sha)
    await first.dispose()
    // In the cache, not in the store agents are handed paths into.
    expect(await cached()).toEqual([folder(sha)])
    await expect(stat(join(home, 'file-store'))).rejects.toMatchObject({ code: 'ENOENT' })
    const second = await read('remote')
    expect(digest(await second.read(0, second.size))).toBe(sha)
    await second.dispose()
    const cloudRef = { item_id: 'remote' }, target = join(home, 'Downloads', 'saved.bin')
    await mkdir(dirname(target))
    const reader = actor.accountId
    expect(await access.download(leave, cloudRef, actor, async () => null, null)).toEqual({ saved: false })
    expect(await savedCopy(home, reader, sha)).toBeNull()
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await access.download(leave, cloudRef, actor, async () => target, null)).toMatchObject({ saved: true, revision: { sha256: sha } })
    expect(digest(await readFile(target))).toBe(sha)
    expect(await savedCopy(home, reader, sha)).toBe(target)
    const [receipt] = await readdir(join(home, 'file-saved'))
    await writeFile(join(home, 'file-saved', receipt!), '{broken')
    expect(await savedCopy(home, reader, sha)).toBeNull()
    await access.download(leave, cloudRef, actor, async () => target, null)
    expect(await savedCopy(home, reader, sha)).toBe(target)
    expect(await savedCopy(home, reader, '0'.repeat(64))).toBeNull()
    expect(await savedCopy(home, 'other', sha)).toBeNull()
    // The person's own file, not the cache's read-only one.
    expect((await stat(target)).mode & 0o200).toBe(0o200)
    expect(await readdir(dirname(target))).toEqual(['saved.bin'])
    expect(reads.remote).toBe(1)
    state.status = 'expired'
    const asked = vi.fn(async () => target)
    expect(await access.download(leave, cloudRef, actor, asked, null)).toEqual({ status: 'expired' })
    expect(asked).not.toHaveBeenCalled()
    // Bytes the window already knows are saved from this machine: the server is not asked at all.
    const asks = network.mock.calls.length, again = join(home, 'Downloads', 'again.bin')
    expect(await access.download(leave, cloudRef, actor, async () => again, { bytes: (await access.here(sha))!, sha256: sha })).toEqual({ saved: true })
    expect(digest(await readFile(again))).toBe(sha)
    expect(await savedCopy(home, reader, sha)).toBe(again)
    // Downloaded through a message's reference, it is on this computer for its folder item too: one record per content.
    const viaMessage = join(home, 'Downloads', 'via-message.bin')
    await access.download(leave, { message_id: 'm1' } as never, actor, async () => viaMessage, { bytes: (await access.here(sha))!, sha256: sha })
    expect(await savedCopy(home, reader, sha)).toBe(viaMessage)
    await access.download(leave, cloudRef, actor, async () => again, { bytes: (await access.here(sha))!, sha256: sha })
    await rm(again)
    expect(await savedCopy(home, reader, sha)).toBeNull()
    await writeFile(again, 'unrelated')
    expect(await savedCopy(home, reader, sha)).toBeNull()
    expect(network.mock.calls.length).toBe(asks)
  })
  it('opens a file in its system app as the person\'s own copy in Downloads: reopened as it is, a new revision beside an edited one', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const content = Buffer.alloc(600_001, 3), next = Buffer.alloc(600_001, 4)
    const { access, revisions, reads, read } = cloud({ remote: content, newer: next }), sha = revisions.remote!.sha256!
    const shown = await read('remote'); await shown.dispose()
    const opened = await access.openWith(leave, { item_id: 'remote' }, actor, '../shown.bin', null, '../Team')
    if ('status' in opened) throw new Error(opened.status)
    expect(opened.path).toBe(join(home, 'Downloads', '咕咕', 'Team', 'shown.bin'))
    expect(digest(await readFile(opened.path))).toBe(sha)
    expect((await stat(opened.path)).mode & 0o200).toBe(0o200)
    expect(reads.remote).toBe(1)
    // Opened again: the same file, not written again.
    const inode = (await stat(opened.path)).ino
    expect(await access.openWith(leave, { item_id: 'remote' }, actor, 'shown.bin', null, 'Team')).toMatchObject({ saved: false, path: opened.path })
    expect((await stat(opened.path)).ino).toBe(inode)
    // Edited in its app: opening the same revision opens the edit, from the bytes the window knows or the server's.
    await writeFile(opened.path, 'edited')
    expect(await access.openWith(leave, { item_id: 'remote' }, actor, 'shown.bin', { bytes: (await access.here(sha))!, sha256: sha }, 'Team')).toMatchObject({ saved: false, path: opened.path })
    expect(await access.openWith(leave, { item_id: 'remote' }, actor, 'shown.bin', null, 'Team')).toMatchObject({ saved: false, path: opened.path })
    expect(await readFile(opened.path, 'utf8')).toBe('edited')
    // A newer revision of the same name goes beside it; the edit stays.
    const newer = await access.openWith(leave, { item_id: 'newer' }, actor, 'shown.bin', null, 'Team')
    if ('status' in newer) throw new Error(newer.status)
    expect(newer.path).toBe(join(home, 'Downloads', '咕咕', 'Team', 'shown (2).bin'))
    expect(digest(await readFile(newer.path))).toBe(revisions.newer!.sha256)
    expect(await readFile(opened.path, 'utf8')).toBe('edited')
    expect((await readdir(dirname(opened.path))).sort()).toEqual(['shown (2).bin', 'shown.bin'])
  })
  async function reportFixture() {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const older = Buffer.from('original'), newer = Buffer.from('revision'), third = Buffer.from('another')
    const { access, network } = cloud({ older, newer, third })
    const folder = join(home, 'Downloads', '咕咕', 'Team')
    await mkdir(folder, { recursive: true })
    const nth = (n: number) => join(folder, n === 1 ? 'notes.bin' : 'notes (' + n + ').bin')
    const browse = (item_id: string) => access.openWith(leave, { item_id }, actor, 'notes.bin', null, 'Team')
    return { access, browse, older, newer, third, network, nth, target: nth(1) }
  }
  it.each(['sent edit', 'identical personal file', 'legacy record', 'different inode'])(
    'does not treat a %s as permission to overwrite', async scenario => {
      const { browse, older, target, nth } = await reportFixture()
      if (scenario === 'identical personal file' || scenario === 'legacy record') await writeFile(target, older)
      if (scenario === 'legacy record') await recordFileOrigin(home, digest(older), target)
      expect(await browse('older')).toMatchObject({ path: target })
      const kept = scenario === 'sent edit' ? Buffer.from('my changes') : older
      if (scenario === 'sent edit') {
        await writeFile(target, kept)
        // Upload records this before it knows whether the upload will succeed.
        await recordFileOrigin(home, digest(kept), target)
      }
      if (scenario === 'different inode') {
        await writeFile(nth(3), older)
        await actualRename(nth(3), target)
      }
      expect(await browse('newer')).toMatchObject({ path: nth(2) })
      expect(await readFile(target)).toEqual(kept)
    },
  )
  it('keeps a save to the destination during a download', async () => {
    const { browse, target, nth, network } = await reportFixture()
    await browse('older')
    const fetch = network.getMockImplementation()!
    network.mockImplementation(async (url, init) => {
      if (String(url) === 'https://objects.invalid/newer') await writeFile(target, 'saved while downloading')
      return fetch(url, init)
    })
    expect(await browse('newer')).toMatchObject({ path: nth(2) })
    expect(await readFile(target, 'utf8')).toBe('saved while downloading')
  })
  it('cannot replace a numbered file created just before publication', async () => {
    const { browse, target, nth } = await reportFixture()
    await writeFile(target, 'mine')
    const arrive = async (to: string) => { if (to === nth(2)) await writeFile(to, 'arrived') }
    fsHooks.rename = async (from, to) => { await arrive(to); await actualRename(from, to) }
    fsHooks.link = async (from, to) => { await arrive(to); await actualLink(from, to) }
    expect(await browse('newer')).toMatchObject({ path: nth(3) })
    expect(await readFile(nth(2), 'utf8')).toBe('arrived')
  })
  it.each([false, true])('checks what was actually moved and protects a new arrival on restore (%s)', async arrived => {
    const { browse, target, nth, older, newer } = await reportFixture()
    await browse('older')
    fsHooks.rename = async (from, to) => {
      if (from === target) await writeFile(target, 'last save')
      await actualRename(from, to)
      if (from === target && arrived) await writeFile(target, 'arrived')
    }
    expect(await browse('newer')).toMatchObject({ path: nth(arrived ? 3 : 2) })
    expect(await readFile(target, 'utf8')).toBe(arrived ? 'arrived' : 'last save')
    expect(await readFile(nth(arrived ? 2 : 1), 'utf8')).toBe('last save')
    expect(await readFile(nth(arrived ? 3 : 2))).toEqual(newer)
    if (arrived) expect(await fileOriginPath(home, digest(older))).toBeNull()
    else expect(await browse('older')).toMatchObject({ path: target, saved: false })
  })
  it('does not overwrite a different file that takes the old name during publication', async () => {
    const { browse, target, nth, older, newer } = await reportFixture()
    await browse('older')
    fsHooks.rename = async (from, to) => {
      await actualRename(from, to)
      if (from === target) await writeFile(target, 'arrived')
    }
    expect(await browse('newer')).toMatchObject({ path: nth(3) })
    expect(await readFile(target, 'utf8')).toBe('arrived')
    expect(await readFile(nth(2))).toEqual(older)
    expect(await readFile(nth(3))).toEqual(newer)
  })
  it('reports the retained original if both publication and restoration fail', async () => {
    const { browse, target, older } = await reportFixture()
    await browse('older')
    let moved = ''
    fsHooks.rename = async (from, to) => {
      await actualRename(from, to)
      if (from === target) moved = to
    }
    fsHooks.link = async (from, to) => {
      if (to === target) throw new Error('folder unavailable')
      await actualLink(from, to)
    }
    await expect(browse('newer')).rejects.toThrow('previous file preserved at')
    expect(await readFile(moved)).toEqual(older)
  })
  it('dispatches each revision before staged cleanup can admit a second open', async () => {
    const { access, target } = await reportFixture()
    const seen: string[] = []
    const launch = async (item_id: string) => {
      const handoff = vi.fn(async (path: string) => { seen.push(await readFile(path, 'utf8')) })
      const result = await access.openWith(leave, { item_id }, actor, 'notes.bin', null, 'Team', undefined, handoff)
      if ('status' in result) throw new Error(result.status)
      // Older hosts handed off only after openWith returned and staging was removed.
      if (!handoff.mock.calls.length) await handoff(result.path)
    }
    let overlap = false
    fsHooks.rm = async (path, options) => {
      if (!overlap && typeof path === 'string' && dirname(path) === dirname(target) && path.endsWith('.part')) {
        overlap = true
        await launch('newer')
      }
      await actualRm(path, options)
    }
    await launch('older')
    expect(overlap).toBe(true)
    expect(seen).toEqual(['original', 'revision'])
  })
  it.each([false, true])('awaits system handoff inside the publication lock (reopen: %s)', async reopen => {
    const { access, browse, target } = await reportFixture()
    if (reopen) await browse('older')
    const launch = vi.fn(async (path: string) => {
      expect(path).toBe(target)
      let acquired = false
      void acquireStateLock(dirname(dirname(path)), 'observe handoff').then(release => { acquired = true; return release() })
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(acquired).toBe(false)
      throw new Error('application declined')
    })
    await expect(access.openWith(leave, { item_id: 'older' }, actor, 'notes.bin', null, 'Team', undefined, launch)).rejects.toThrow('application declined')
    expect(launch).toHaveBeenCalledExactlyOnceWith(target)
    expect(await browse('newer')).toMatchObject({ path: target })
  })
  it('keeps the old inode reachable if its last writer saves during escrow cleanup', async () => {
    const { browse, target, newer } = await reportFixture()
    await browse('older')
    const editor = await open(target, 'r+')
    let edited = false
    try {
      fsHooks.rm = async (path, options) => {
        if (typeof path === 'string' && path.includes('.open-') && path.endsWith('original')) {
          await editor.writeFile('saved after check')
          edited = true
        }
        await actualRm(path, options)
      }
      expect(await browse('newer')).toMatchObject({ path: target })
    } finally { await editor.close() }
    expect(edited).toBe(true)
    expect(await readFile(target)).toEqual(newer)
    expect(await readFile(join(dirname(dirname(target)), 'Previous versions', 'notes.bin'), 'utf8')).toBe('saved after check')
  })
  it('retains both an occupied recovery name and writes through the old handle after handoff', async () => {
    const { browse, target, newer } = await reportFixture()
    const recovery = join(dirname(dirname(target)), 'Previous versions')
    await mkdir(recovery)
    await writeFile(join(recovery, 'notes.bin'), 'mine')
    await browse('older')
    const editor = await open(target, 'r+')
    try {
      expect(await browse('newer')).toMatchObject({ path: target })
      await editor.writeFile('after handoff')
    } finally { await editor.close() }
    expect(await readFile(join(recovery, 'notes.bin'), 'utf8')).toBe('mine')
    expect(await readFile(join(recovery, 'notes (2).bin'), 'utf8')).toBe('after handoff')
    expect(await readFile(target)).toEqual(newer)
  })
  it.each([true, false])('reserves the actual recovery name before replacing a revision (access denied: %s)', async denied => {
    const { access, browse, target, older, newer, nth } = await reportFixture()
    const recovery = join(dirname(dirname(target)), 'Previous versions')
    await mkdir(recovery)
    await writeFile(join(recovery, 'notes.bin'), 'mine')
    await browse('older')
    const inode = (await stat(target)).ino
    const backup = join(recovery, 'notes (2).bin')
    const events: string[] = []
    fsHooks.link = async (from, to) => {
      if (to === backup) {
        events.push('reserve')
        if (denied) throw Object.assign(new Error('read-only recovery'), { code: 'EACCES' })
      }
      await actualLink(from, to)
    }
    fsHooks.rename = async (from, to) => {
      if (from === target) events.push('move')
      await actualRename(from, to)
    }
    const launch = vi.fn(async (path: string) => { expect(await readFile(path)).toEqual(newer) })
    const dest = denied ? nth(2) : target
    expect(await access.openWith(leave, { item_id: 'newer' }, actor, 'notes.bin', null, 'Team', undefined, launch)).toMatchObject({ path: dest, saved: true })
    expect(launch).toHaveBeenCalledExactlyOnceWith(dest)
    expect(events).toEqual(denied ? ['reserve'] : ['reserve', 'move'])
    const kept = denied ? target : backup
    expect((await stat(kept)).ino).toBe(inode)
    expect(await readFile(kept)).toEqual(older)
    expect(await readFile(join(recovery, 'notes.bin'), 'utf8')).toBe('mine')
    const pair = ['notes (2).bin', 'notes.bin']
    expect((await readdir(recovery)).sort()).toEqual(denied ? ['notes.bin'] : pair)
    expect((await readdir(dirname(target))).sort()).toEqual(denied ? pair : ['notes.bin'])
    if (denied) expect(await browse('older')).toMatchObject({ path: target, saved: false })
    expect(await browse('newer')).toMatchObject({ path: dest, saved: false })
  })
  it.each(['free', 'reclaimed', 'locked'])('keeps a concurrent save at the recovery name after a failed move (%s)', async scenario => {
    const { access, browse, target, older, newer, nth } = await reportFixture()
    await browse('older')
    const original = (await stat(target)).ino
    const recovery = join(dirname(dirname(target)), 'Previous versions')
    const reserved = join(recovery, 'notes.bin'), incoming = join(home, 'pending-save')
    await writeFile(incoming, 'other editor')
    const saved = (await stat(incoming)).ino
    const busy = Object.assign(new Error('busy'), { code: 'EBUSY' })
    // Save at the last instant before either form of cleanup touches the public name.
    fsHooks.rm = async (path, options) => {
      if (path === reserved) await actualRename(incoming, reserved)
      await actualRm(path, options)
    }
    fsHooks.rename = async (from, to) => {
      if (from === target) throw busy
      if (from === reserved) {
        await actualRename(incoming, reserved)
        if (scenario === 'locked') throw busy
      }
      await actualRename(from, to)
      if (from === reserved && scenario === 'reclaimed') await writeFile(reserved, 'second save', { flag: 'wx' })
    }
    const launch = vi.fn(async (path: string) => { expect(await readFile(path)).toEqual(newer) })
    expect(await access.openWith(leave, { item_id: 'newer' }, actor, 'notes.bin', null, 'Team', undefined, launch)).toMatchObject({ path: nth(2), saved: true })
    expect(launch).toHaveBeenCalledExactlyOnceWith(nth(2))
    expect((await stat(target)).ino).toBe(original)
    expect(await readFile(target)).toEqual(older)
    expect((await readdir(dirname(target))).sort()).toEqual(['notes (2).bin', 'notes.bin'])
    const kept = scenario === 'reclaimed' ? join(recovery, 'notes (2).bin') : reserved
    expect(await readFile(kept, 'utf8')).toBe('other editor')
    expect((await stat(kept)).ino).toBe(saved)
    if (scenario === 'reclaimed') expect(await readFile(reserved, 'utf8')).toBe('second save')
  })
  it('saves alongside when the recovery location is occupied by a file', async () => {
    const { browse, target, older, newer, nth } = await reportFixture()
    const obstacle = join(dirname(dirname(target)), 'Previous versions')
    await writeFile(obstacle, 'mine')
    await browse('older')
    expect(await browse('newer')).toMatchObject({ path: nth(2) })
    expect(await readFile(target)).toEqual(older)
    expect(await readFile(nth(2))).toEqual(newer)
    expect(await readFile(obstacle, 'utf8')).toBe('mine')
  })
  it('does not lose another upload of the same bytes during origin removal', async () => {
    const { browse, older, target } = await reportFixture()
    const sha = digest(older), upload = join(home, 'other.bin')
    await browse('older')
    await writeFile(upload, older)
    let rebound = false
    fsHooks.rm = async (path, options) => {
      if (path === join(home, 'file-origins', sha) || path === join(home, 'file-opened-paths', sha)) {
        await recordFileOrigin(home, sha, upload)
        rebound = true
      }
      await actualRm(path, options)
    }
    expect(await browse('newer')).toMatchObject({ path: target })
    expect(rebound).toBe(true)
    expect(await fileOriginPath(home, sha)).toBe(upload)
    expect((await localCopy(home, sha, true))?.path).toBe(upload)
  })
  it('preserves an edit through an outstanding handle during bookkeeping', async () => {
    const { browse, target, newer, nth } = await reportFixture()
    await browse('older')
    const editor = await open(target, 'r+')
    try {
      fsHooks.rename = async (from, to) => {
        if (to === join(home, 'file-opened-paths', digest(newer))) await editor.writeFile('late edit')
        await actualRename(from, to)
      }
      expect(await browse('newer')).toMatchObject({ path: target })
      expect(await readFile(target)).toEqual(newer)
      expect(await readFile(nth(2), 'utf8')).toBe('late edit')
    } finally { await editor.close() }
  })
  it.each(['new origin', 'old origin', 'write receipt'])('does not reopen the wrong revision on failure of %s', async fault => {
    const { browse, target, older, newer } = await reportFixture()
    await browse('older')
    const failure = new Error('registry unavailable')
    fsHooks.rename = async (from, to) => {
      if (fault === 'new origin' && to === join(home, 'file-opened-paths', digest(newer))) throw failure
      if (fault === 'write receipt' && dirname(to) === join(home, 'file-opened')) throw failure
      await actualRename(from, to)
    }
    fsHooks.rm = async (path, options) => {
      if (fault === 'old origin' && path === join(home, 'file-opened-paths', digest(older))) throw failure
      await actualRm(path, options)
    }
    await expect(browse('newer')).rejects.toThrow('registry unavailable')
    delete fsHooks.rename; delete fsHooks.rm
    const files = await readdir(dirname(target))
    expect(await Promise.all(files.map(name => readFile(join(dirname(target), name), 'utf8')))).toContain('original')
    const reopened = await browse('older')
    if ('status' in reopened) throw new Error(reopened.status)
    expect(await readFile(reopened.path)).toEqual(older)
  })
  it('keeps just the winning revision at a shared path across concurrent opens', async () => {
    const { browse, target, older, newer, third } = await reportFixture()
    await browse('older')
    await Promise.all([browse('newer'), browse('third')])
    const final = digest(await readFile(target))
    expect([digest(newer), digest(third)]).toContain(final)
    for (const sha of [older, newer, third].map(digest)) {
      expect(await fileOriginPath(home, sha)).toBe(final === sha ? target : null)
    }
  })
  it('opens both when one moves the name aside while the other is starting to write it', async () => {
    const { browse, target, newer, third } = await reportFixture()
    await browse('older')
    let movedAside!: () => void, looked!: () => void, held = false
    const aside = new Promise<void>(done => { movedAside = done }), checked = new Promise<void>(done => { looked = done })
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 50
    // A look at the name by the writer itself, outside the publication lock (openedFile.ts), is held between its lstat
    // and its realpath until the other open has moved the file away.
    fsHooks.realpath = async file => {
      const stack = new Error().stack!
      if (held || file !== target || !stack.includes('writeFileAt') || stack.includes('openedFile.ts')) return actualRealpath(file)
      held = true
      await aside
      try { return await actualRealpath(file) } finally { looked() }
    }
    fsHooks.rename = async (from, to) => {
      await actualRename(from, to)
      if (from === target && held) { movedAside(); await checked }
    }
    try {
      const opened = await Promise.allSettled([browse('newer'), browse('third')])
      expect(opened.map(result => result.status === 'rejected' ? String(result.reason) : result.status)).toEqual(['fulfilled', 'fulfilled'])
      expect([digest(newer), digest(third)]).toContain(digest(await readFile(target)))
    } finally { Error.stackTraceLimit = limit }
  })
  // The write's permission check refuses names that lead into protected private storage; it has no notion of a project.
  describe('a name that is a symlink', () => {
    afterEach(() => { vi.unstubAllEnvs() })
    async function linked(where: 'protected' | 'elsewhere') {
      const fixture = await reportFixture()
      vi.stubEnv('GUGU_HOME', home)
      const directory = where === 'protected' ? privateServicePermissionDirectory() : join(home, 'elsewhere')
      await mkdir(directory, { recursive: true })
      const pointed = join(directory, 'state.json')
      await writeFile(pointed, 'untouched')
      await symlink(pointed, fixture.target)
      const save = () => fixture.access.download(leave, { item_id: 'newer' }, actor, async () => fixture.target, null)
      return { ...fixture, pointed, save }
    }
    it('into protected storage is refused when a file is opened under it', async () => {
      const { browse, target, pointed } = await linked('protected')
      await expect(browse('newer')).rejects.toThrow(PRIVATE_PERMISSION_STATE_REFUSAL)
      expect(await readFile(pointed, 'utf8')).toBe('untouched')
      expect((await lstat(target)).isSymbolicLink()).toBe(true)
      expect(await readdir(dirname(target))).toEqual(['notes.bin'])
    })
    it('into protected storage is refused when a file is saved onto it', async () => {
      const { save, target, pointed } = await linked('protected')
      await expect(save()).rejects.toThrow(PRIVATE_PERMISSION_STATE_REFUSAL)
      expect(await readFile(pointed, 'utf8')).toBe('untouched')
      expect((await lstat(target)).isSymbolicLink()).toBe(true)
      expect(await readdir(dirname(target))).toEqual(['notes.bin'])
    })
    it('to a file elsewhere is never written through: an open takes another name', async () => {
      const { browse, pointed, newer, nth } = await linked('elsewhere')
      expect(await browse('newer')).toMatchObject({ path: nth(2) })
      expect(await readFile(nth(2))).toEqual(newer)
      expect(await readFile(pointed, 'utf8')).toBe('untouched')
    })
    it('to a file elsewhere is never written through: a save replaces the link itself', async () => {
      const { save, target, pointed, newer } = await linked('elsewhere')
      await expect(save()).resolves.toMatchObject({ saved: true })
      expect((await lstat(target)).isSymbolicLink()).toBe(false)
      expect(await readFile(target)).toEqual(newer)
      expect(await readFile(pointed, 'utf8')).toBe('untouched')
    })
  })
  it('uses a separate exclusive save on a volume without hard links', async () => {
    const { browse, target, older, newer, nth } = await reportFixture()
    await browse('older')
    fsHooks.platform = 'win32'
    fsHooks.link = async (from, to) => {
      if (dirname(to).startsWith(dirname(target))) throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
      await actualLink(from, to)
    }
    expect(await browse('newer')).toMatchObject({ path: nth(2) })
    expect(await readFile(target)).toEqual(older)
    expect(await readFile(nth(2))).toEqual(newer)
  })
  it('replaces an unedited copy with the revision opened; an edited copy or a file of the person\'s own keeps its name', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const { access, revisions } = cloud({ remote: Buffer.alloc(1000, 3), newer: Buffer.alloc(1000, 4), fresh: Buffer.alloc(1000, 5) })
    const at = async (item: string) => {
      const opened = await access.openWith(leave, { item_id: item }, actor, 'report.bin', null, 'Team')
      if ('status' in opened) throw new Error(opened.status)
      return opened.path
    }
    const folder = join(home, 'Downloads', '咕咕', 'Team'), report = join(folder, 'report.bin')
    // Not edited: a newer revision is written over it, in the same place; the earlier one opened again comes back there.
    expect(await at('remote')).toBe(report)
    expect(await at('newer')).toBe(report)
    expect(digest(await readFile(report))).toBe(revisions.newer!.sha256)
    expect(await at('remote')).toBe(report)
    expect(digest(await readFile(report))).toBe(revisions.remote!.sha256)
    expect(await readdir(folder)).toEqual(['report.bin'])
    // Edited: kept as it is; the other revision goes beside it.
    await writeFile(report, 'edited')
    expect(await at('newer')).toBe(join(folder, 'report (2).bin'))
    expect(await readFile(report, 'utf8')).toBe('edited')
    expect(await at('remote')).toBe(report)
    expect(await readFile(report, 'utf8')).toBe('edited')
    // A file of the person's own under that name (no open wrote it) is never written over.
    const own = join(folder, 'notes.bin')
    await writeFile(own, 'mine')
    const opened = await access.openWith(leave, { item_id: 'fresh' }, actor, 'notes.bin', null, 'Team')
    if ('status' in opened) throw new Error(opened.status)
    expect(opened.path).toBe(join(folder, 'notes (2).bin'))
    expect(await readFile(own, 'utf8')).toBe('mine')
  })
  it.each(['EBUSY', 'EPERM', 'EACCES'])('opens a new revision beside an unchanged copy whose replacement returns %s on Windows', async code => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const older = Buffer.alloc(1000, 3), newer = Buffer.alloc(1000, 4)
    const { access } = cloud({ older, newer })
    const browse = (item_id: string) => access.openWith(leave, { item_id }, actor, 'report.docx', null, 'Team')
    const folder = join(home, 'Downloads', '咕咕', 'Team')
    const target = join(folder, 'report.docx'), occupied = join(folder, 'report (2).docx'), alternate = join(folder, 'report (3).docx')
    expect(await browse('older')).toMatchObject({ saved: true, path: target })
    await writeFile(occupied, 'unrelated file')

    // Reads remain possible; only replacing the old destination is denied, as with a handle without delete sharing.
    fsHooks.platform = 'win32'
    const attempted = vi.fn(async (path: string, dest: string) => {
      expect(path).toBe(target)
      expect(await readFile(path)).toEqual(older)
      throw Object.assign(new Error('rename denied'), { code, syscall: 'rename', path, dest })
    })
    fsHooks.rename = (from, to) => from === target ? attempted(from, to) : actualRename(from, to)
    expect(await browse('newer')).toMatchObject({ saved: true, path: alternate })
    expect(attempted).toHaveBeenCalledTimes(1)
    expect(await readdir(join(dirname(folder), 'Previous versions'))).toEqual([])
    expect(await readFile(target)).toEqual(older)
    expect(await readFile(occupied, 'utf8')).toBe('unrelated file')
    expect(await readFile(alternate)).toEqual(newer)
    expect((await readdir(folder)).sort()).toEqual(['report (2).docx', 'report (3).docx', 'report.docx'])
    expect(await browse('older')).toMatchObject({ saved: false, path: target })
    expect(await browse('newer')).toMatchObject({ saved: false, path: alternate })
  })
  it.each([['ENOSPC', true], ['EACCES', false], ['EACCES', true]] as const)(
    'leaves %s as the original error without making a numbered copy (existing destination: %s)', async (code, hasOld) => {
      await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
      const older = Buffer.alloc(1000, 3), newer = Buffer.alloc(1000, 4)
      const { access } = cloud({ older, newer })
      const browse = (item_id: string) => access.openWith(leave, { item_id }, actor, 'report.docx', null, 'Team')
      const folder = join(home, 'Downloads', '咕咕', 'Team'), target = join(folder, 'report.docx')
      if (hasOld) expect(await browse('older')).toMatchObject({ saved: true, path: target })
      else await mkdir(folder, { recursive: true })
      fsHooks.platform = 'win32'
      const original = Object.assign(new Error('rename denied'), { code, syscall: 'rename', dest: target })
      const denied = vi.fn(async (path: string) => {
        if (path === target) throw original
        throw new Error('folder refused a new name too')
      })
      fsHooks.rename = (from, to) => from === target ? denied(from) : actualRename(from, to)
      fsHooks.link = (from, to) => dirname(to) === folder ? denied(to) : actualLink(from, to)
      await expect(browse('newer')).rejects.toBe(original)
      if (code === 'ENOSPC' || !hasOld) expect(denied).toHaveBeenCalledTimes(1)
      expect(await readdir(folder)).toEqual(hasOld ? ['report.docx'] : [])
      if (hasOld) expect(await readFile(target)).toEqual(older)
    },
  )
  it('opens a file this machine sent as a copy, leaving the original as the person keeps it', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const content = Buffer.alloc(1000, 6), original = join(home, 'mine.bin')
    const { access, revisions, network } = cloud({ remote: content }), sha = revisions.remote!.sha256!
    await writeFile(original, content)
    await recordFileOrigin(home, sha, original)
    const asks = network.mock.calls.length
    const opened = await access.openWith(leave, { item_id: 'remote' }, actor, 'mine.bin', { bytes: (await access.here(sha))!, sha256: sha }, 'Team')
    if ('status' in opened) throw new Error(opened.status)
    expect(opened.path).toBe(join(home, 'Downloads', '咕咕', 'Team', 'mine.bin'))
    expect(digest(await readFile(opened.path))).toBe(sha)
    expect(network.mock.calls.length).toBe(asks)
    await writeFile(opened.path, 'edited')
    expect(digest(await readFile(original))).toBe(sha)
  })
  // The copy this machine has may change between finding it and cloning it (the person edits the file it sent): changed
  // bytes are not that revision, and are never saved as it.
  it('refuses to save a copy whose bytes changed after it was found', async () => {
    const { access, network } = cloud({})
    const content = Buffer.alloc(1000, 8), sha = digest(content), original = join(home, 'mine.bin'), target = join(home, 'saved.bin')
    await writeFile(original, content)
    await recordFileOrigin(home, sha, original)
    const found = (await access.here(sha))!
    expect(found.path).toBe(original)
    await writeFile(original, 'edited while it was saved')
    await expect(access.download(leave, ref, actor, async () => target, { bytes: found, sha256: sha })).rejects.toThrow('changed while it was saved')
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(home)).filter(name => name.startsWith('saved.bin'))).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })
  it('an agent\'s download of a file this machine already read is cloned from the cache, not fetched again', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const content = Buffer.alloc(600_001, 5)
    const { access, revisions, reads, read } = cloud({ remote: content }), sha = revisions.remote!.sha256!
    await (await read('remote')).dispose()
    expect(reads.remote).toBe(1)
    const file = await access.resolveAccount({ id: 'remote' }, null)
    if (file?.status !== 'ready') throw new Error('ready expected')
    const saved = await saveToFileStore(file, home, 'remote.bin')
    expect(reads.remote).toBe(1)
    expect(digest(await readFile(saved.file_path))).toBe(sha)
    expect((await stat(saved.file_path)).mode & 0o777).toBe(0o444)
    // Its own file (a clone where the filesystem can), not a link: a path handed out never reaches the cache's bytes.
    const [cachedName] = await readdir(join(home, 'file-cache', folder(sha)))
    expect((await stat(saved.file_path)).ino).not.toBe((await stat(join(home, 'file-cache', folder(sha), cachedName!))).ino)
  })
  it('releases known bytes when saving is cancelled or the picker rejects without asking the cloud', async () => {
    const { access, network } = cloud({})
    const known = { size: 3, read: vi.fn(async () => new Uint8Array([1, 2, 3])), dispose: vi.fn(async () => {}) }
    const pickFailure = new Error('Save picker unavailable')

    await expect(access.download(leave, ref, actor, async () => null, { bytes: known, sha256: 'a'.repeat(64) })).resolves.toEqual({ saved: false })
    expect(known.dispose).toHaveBeenCalledOnce()
    known.dispose.mockClear()
    await expect(access.download(leave, ref, actor, async () => { throw pickFailure }, { bytes: known, sha256: 'a'.repeat(64) })).rejects.toBe(pickFailure)
    expect(known.dispose).toHaveBeenCalledOnce()
    expect(known.read).not.toHaveBeenCalled()
    expect(network).not.toHaveBeenCalled()
  })

  it('writes a pathless known file from its bytes and releases the copy', async () => {
    const { access, network } = cloud({})
    const content = new Uint8Array([1, 2, 3])
    const known = { size: content.length, read: vi.fn(async (offset: number, length: number) => content.subarray(offset, offset + length)), dispose: vi.fn(async () => {}) }
    const target = join(home, 'known.bin')

    await expect(access.download(leave, ref, actor, async () => target, { bytes: known, sha256: digest(content) })).resolves.toEqual({ saved: true })
    expect(await readFile(target)).toEqual(Buffer.from(content))
    expect(known.dispose).toHaveBeenCalledOnce()
    expect(network).not.toHaveBeenCalled()
  })

  it('returns no local named file but requires an item id when network resolution would be needed', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const { access, network } = cloud({})
    const named = { chat: 'missing-group', name: 'missing.bin' }

    await expect(access.resolveAccount(named, null, { localOnly: true })).resolves.toBeNull()
    await expect(access.resolveAccount(named, null)).rejects.toThrow('File must first be resolved to its item id')
    expect(network).not.toHaveBeenCalled()
  })

  it('past its byte budget drops the copy used longest ago, never one being read, and a dropped one is written again when it is wanted', async () => {
    const files = { a: Buffer.alloc(400_000, 1), b: Buffer.alloc(400_000, 2), c: Buffer.alloc(400_000, 3), d: Buffer.alloc(400_000, 4), e: Buffer.alloc(400_000, 5) }
    const sha = (id: keyof typeof files) => digest(files[id]), writes: Record<string, number> = {}
    const cache = createFileCache(join(home, 'file-cache'), 1_000_000)
    // What a read over the network does: the bytes go into the cache's directory, verified as they are written.
    const read = async (id: keyof typeof files) => (await cache.read(sha(id), async () => {
      writes[id] = (writes[id] ?? 0) + 1
      await storeFileBytes(cache.directory, sha(id), `${id}.bin`, '', { size: files[id].length, read: async (offset, length) => files[id].subarray(offset, offset + length) })
    }))!
    const settle = async () => { await new Promise(done => setTimeout(done, 20)); await cache.idle() }
    for (const id of ['a', 'b'] as const) { await (await read(id)).dispose(); await settle() }
    // `a` is read again, and held: `b` is now the copy used longest ago.
    const held = await read('a')
    await settle()
    await (await read('c')).dispose(); await settle()
    expect(await cached()).toEqual([sha('a'), sha('c')].map(folder).sort())
    // While `a` is being read nothing takes it, though the two newer copies alone fill the budget.
    await (await read('b')).dispose(); await settle()
    expect(await cached()).toEqual([sha('a'), sha('b'), sha('c')].map(folder).sort())
    expect(digest(await held.read(0, held.size))).toBe(sha('a'))
    // Let go, the cache is over its budget and trims at once, without waiting for the next write. What goes is the copy
    // used longest ago, which is `c`: `a` was in use until this moment, whether or not the system counted its reads.
    await held.dispose(); await settle()
    expect(await cached()).toEqual([sha('a'), sha('b')].map(folder).sort())
    for (const id of ['d', 'e'] as const) { await (await read(id)).dispose(); await settle() }
    expect(await cached()).toEqual([sha('d'), sha('e')].map(folder).sort())
    // A dropped copy is not lost: it is written again the next time it is wanted. A copy still here is not.
    expect(writes).toEqual({ a: 1, b: 2, c: 1, d: 1, e: 1 })
    const again = await read('a')
    expect(digest(await again.read(0, again.size))).toBe(sha('a'))
    await again.dispose()
    expect(writes.a).toBe(2)
    expect(await cache.read('f'.repeat(64))).toBeNull()
  })
  it('keeps the last copy used when the filesystem coalesces file access stamps', async () => {
    const directory = join(home, 'file-cache'), cache = createFileCache(directory, 2)
    const sha = (name: string) => digest(Buffer.from(name))
    const put = async (name: string) => {
      const dir = join(directory, folder(sha(name)))
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, name), name)
    }
    // Seed two one-byte copies with b newer than a. Simulate a filesystem returning the first
    // atime in the second even after a second successful access stamp, without sleeping.
    const first = new Date(1_700_000_000_100), next = new Date(1_700_000_000_200)
    for (const [name, time] of [['a', first], ['b', next]] as const) {
      await put(name)
      await utimes(join(directory, folder(sha(name)), name), time, time)
      await utimes(join(directory, folder(sha(name))), time, time)
    }
    const a = (await cache.read(sha('a')))!
    await a.dispose()
    await utimes(a.path, first, first)
    const c = (await cache.read(sha('c'), () => put('c')))!
    await c.dispose()
    await cache.idle()
    expect(await cached()).toEqual([sha('a'), sha('c')].map(folder).sort())
  })
  it('keeps a copy released before its cache listing returns', async () => {
    const directory = join(home, 'file-cache'), cache = createFileCache(directory, 2)
    const sha = (name: string) => digest(Buffer.from(name))
    const put = async (name: string, time?: number) => {
      const dir = join(directory, folder(sha(name))), path = join(dir, name)
      await mkdir(dir, { recursive: true })
      await writeFile(path, name)
      if (time) await utimes(path, time, time)
    }
    // Pin A before B on both clocks. Only releasing A can make it newer.
    const first = 1_700_000_000, next = first + 10
    await put('a', first); await put('b', next)
    const a = (await cache.read(sha('a')))!
    const b = (await cache.read(sha('b')))!
    await b.dispose()
    await utimes(dirname(a.path), first, first)
    await utimes(dirname(b.path), next, next)
    const release = vi.fn(a.dispose)
    fsHooks.listing = { dir: join(directory, folder(sha('a'))), release }
    const c = (await cache.read(sha('c'), () => put('c')))!
    try {
      await cache.idle()
      expect(release).toHaveBeenCalledOnce()
      expect(await cached()).toEqual([sha('a'), sha('c')].map(folder).sort())
    } finally { await c.dispose() }
  })
  it('reads a copy over the network once when two ask for it at the same time', async () => {
    const content = Buffer.alloc(200_000, 6), sha = digest(content), cache = createFileCache(join(home, 'file-cache'))
    let fills = 0
    const fill = async () => {
      fills++
      await new Promise(done => setTimeout(done, 20))
      await storeFileBytes(cache.directory, sha, 'both.bin', '', { size: content.length, read: async (offset, length) => content.subarray(offset, offset + length) })
    }
    const [one, other] = await Promise.all([cache.read(sha, fill), cache.read(sha, fill)])
    expect(fills).toBe(1)
    for (const copy of [one!, other!]) { expect(digest(await copy.read(0, copy.size))).toBe(sha); await copy.dispose() }
    // Whoever waited on a read that failed reads for itself.
    const lost = digest(Buffer.alloc(10, 1)), failing = vi.fn(async () => { await new Promise(done => setTimeout(done, 20)); throw new Error('cut') })
    const [first, second] = await Promise.allSettled([cache.read(lost, failing), cache.read(lost, failing)])
    expect([first.status, second.status]).toEqual(['rejected', 'rejected'])
    expect(failing).toHaveBeenCalledTimes(2)
  })
  it('records the file the person read once the server acknowledged it, and what they sent; it opens offline while its bytes are here', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const content = Buffer.alloc(100_000, 4)
    const { access, revisions, read } = cloud({ remote: content, card: Buffer.alloc(1_000, 5), theirs: Buffer.alloc(2_000, 6) }), sha = revisions.remote!.sha256!
    // What the window read (a message's card) is recorded as well as what the resolver read: letting the read go waits for it.
    await (await read('card')).dispose()
    expect(await access.knownFile('card')).toMatchObject({ item_id: 'card' })
    const file = await access.resolveAccount({ id: 'remote' }, null)
    if (file?.status !== 'ready') throw new Error('Missing fixture')
    expect(digest(await file.read(0, content.length))).toBe(sha)
    await file.dispose()
    expect(await access.knownFile('remote')).toMatchObject({ item_id: 'remote', chat_id: 'group', sha256: sha })
    expect(await access.knownFile('other')).toBeNull()
    // One record per file: the latest replaces it (here, new content the person sent into it).
    await access.recordSent({ ...revisions.card!, item_id: 'remote' }, actor)
    expect(await access.knownFile('remote')).toMatchObject({ item_id: 'remote', sha256: revisions.card!.sha256 })
    expect(await readdir(join(home, 'file-revisions', 'owner'))).toEqual(expect.arrayContaining(['card', 'remote']))
    // An agent reads as itself: what it read, in a chat the person may not be in, does not open for the person.
    const agents = await access.resolveAccount({ id: 'theirs' }, 'agent')
    if (agents?.status !== 'ready') throw new Error('Missing fixture')
    await agents.read(0, 1); await agents.dispose()
    expect(await access.knownFile('theirs')).toBeNull()
    // Refused: the file's record goes; its bytes stay a cache copy (another file may be the same bytes).
    await access.forgetFile('card')
    expect(await access.knownFile('card')).toBeNull()
    expect(await cached()).toContain(folder(revisions.card!.sha256!))
    // Sent by the person: recorded, and it opens from the bytes here; sent as an agent, not.
    await access.recordSent(revisions.card!, { accountId: 'owner', actorId: 'agent' })
    expect(await access.knownFile('card')).toBeNull()
    await access.recordSent(revisions.card!, actor)
    expect(await access.knownFile('card')).toMatchObject({ item_id: 'card', sha256: revisions.card!.sha256 })
    // The bytes not here for now, the file does not open; the record stays for when they are back.
    await rm(join(home, 'file-cache'), { recursive: true, force: true })
    expect(await access.knownFile('card')).toBeNull()
    await (await read('card')).dispose()
    expect(await access.knownFile('card')).toMatchObject({ item_id: 'card' })
    // Signed out: nothing this account read opens offline.
    await access.forgetAccount('owner')
    expect(await access.knownFile('card')).toBeNull()
  })
  it('reads the file store before the cache, and the main resolver (Apps, agents) reads this machine\'s copy before anything is signed', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    const content = Buffer.alloc(300_000, 9)
    const { access, revisions, reads, network } = cloud({ remote: content }), sha = revisions.remote!.sha256!
    const file = await access.resolve({ item_id: 'remote' }, actor)
    if (file.status !== 'ready') throw new Error('Missing fixture')
    await saveToFileStore(file, home)
    const kept = await access.here(sha)
    expect(digest(await kept!.read(0, kept!.size))).toBe(sha)
    await kept!.dispose()
    await expect(stat(join(home, 'file-cache'))).rejects.toMatchObject({ code: 'ENOENT' })
    const again = await access.resolve({ item_id: 'remote' }, actor)
    if (again.status !== 'ready') throw new Error('Missing fixture')
    expect(digest(await again.read(0, content.length))).toBe(sha)
    await again.dispose()
    expect(reads.remote).toBe(1)
    expect(network.mock.calls.filter(([url]) => String(url).endsWith('/file-download'))).toHaveLength(1)
  })
})

describe('local read fence and verified snapshot', () => {
  it('uses the active account process for reads and upload choices, never the window’s device cache', async () => {
    const { client } = settingsRow(() => ({ device_file_upload: { 'host-device': false, 'other-device': true } }))
    const network = vi.fn(async () => { throw new Error('Unexpected network request') })
    const accountProcessDevice = vi.fn(async (owner: string) => owner === 'owner' ? 'host-device' : null)
    const files = createDesktopFileAccess({
      auth: async () => ({ userId: accountId, accessToken: 'memory-only-token' }), accountProcessDevice,
      links: () => null, tempRoot, fetch: network, rpc: network, env, home,
      accountEnv: () => env, downloads: join(home, 'Downloads'), settings: client,
    })
    const opened = await files.resolveAccount({ id: 'item' }, null, { localOnly: true })
    expect(opened?.status).toBe('ready')
    if (opened?.status === 'ready') await opened.dispose()
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'other-device')
    await expect(files.publish.local()).resolves.toBe(true)
    accountId = 'other'
    await writeDeviceIdCache(deviceFile(env, 'other'), 'host-device')
    await expect(files.resolveAccount({ id: 'item' }, null, { localOnly: true })).rejects.toThrow('Account device unavailable')
    await expect(files.publish.local()).rejects.toThrow('Account device unavailable')
    expect(accountProcessDevice).toHaveBeenLastCalledWith('other')
    expect(network).not.toHaveBeenCalled()
  })

  it('the production composition root opens a local probe by item or folder path from this device\'s records alone: no network, auth refresh or SSH dial', async () => {
    await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device')
    await rememberProjectFile({ ...revision, workspace: { path: 'file.bin', parent_id: null, created_at: '2026-10-24T00:00:00Z', updated_at: '2026-10-24T00:00:00Z', created_by: 'owner', source_message_ids: [] } }, 'owner', env)
    const network = vi.fn(async () => { throw new Error('Unexpected network request') })
    const links = vi.fn(() => null)
    const access = createDesktopFileAccess({ auth: async () => ({ userId: accountId, accessToken: 'memory-only-token' }), links, tempRoot, fetch: network as typeof fetch, rpc: network, env, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings: noSettings })
    expect(access.handlers('realtime')).toEqual({})
    expect(Object.keys(access.handlers('ssh'))).toEqual(['file.read'])
    for (const named of [{ id: 'item' }, { chat: 'group', name: 'file.bin' }]) {
      const file = await access.resolveAccount(named, null, { localOnly: true })
      expect(file?.status).toBe('ready')
      if (file?.status !== 'ready') throw new Error('Expected local file')
      expect(file.revision.workspace?.path).toBe('file.bin')
      expect(await file.read(500_000, 2)).toEqual(new Uint8Array([83, 83]))
      await file.dispose()
    }
    expect(network).not.toHaveBeenCalled(); expect(links).not.toHaveBeenCalled()
    accountId = 'other'
    await expect(access.resolveAccount({ id: 'item' }, null, { localOnly: true })).rejects.toThrow('device.json missing')
    expect(network).not.toHaveBeenCalled()
  })
  it('keeps a read\'s chunks in one private file, each at its offset, and goes on from the ones recorded there', async () => {
    const key = 'ab'.repeat(32), first = createFileChunkCache(tempRoot)
    expect(await first.get(key, 0)).toBeNull()
    expect(await readdir(tempRoot).catch(() => []), 'looking makes nothing').toEqual([])
    // Out of order and at once, as a read's connections write them.
    const tail = new Uint8Array([7, 8, 9]), head = new Uint8Array(512 * 1024).fill(5)
    await Promise.all([first.put(key, 1, tail), first.put(key, 0, head)])
    const second = createFileChunkCache(tempRoot)
    expect(await second.get(key, 1)).toEqual(tail)
    expect(await second.get(key, 2)).toBeNull()
    expect((await stat(join(tempRoot, `open-${key}`))).mode & 0o777).toBe(0o700)
    expect((await stat(join(tempRoot, `open-${key}`, 'data'))).mode & 0o777).toBe(0o600)
    expect((await readdir(join(tempRoot, `open-${key}`))).sort()).toEqual(['data', 'done'])
    expect((await stat(join(tempRoot, `open-${key}`, 'data'))).size).toBe(512 * 1024 + 3)
    // A chunk is written once: the same bytes again are fine, other bytes are refused and change nothing.
    await second.put(key, 1, tail)
    await expect(second.put(key, 1, new Uint8Array([7, 8, 0]))).rejects.toThrow('SHA-256')
    expect(await first.get(key, 1)).toEqual(tail)
    // Handed over only when every chunk is there: then it is the file itself, out of the cache, to one taker.
    expect(await first.take!(key, 3)).toBeNull()
    expect(await first.get(key, 1)).toEqual(tail)
    const whole = await first.take!(key, 2)
    expect(await readFile(whole!)).toEqual(Buffer.concat([head, tail]))
    expect(await second.take!(key, 2)).toBeNull()
    expect(await second.get(key, 1)).toBeNull()
    // Whoever puts under this key next starts a new file: the one handed over is not written to.
    await second.put(key, 1, new Uint8Array([1, 1, 1]))
    expect(await readFile(whole!)).toEqual(Buffer.concat([head, tail]))
    expect(await second.get(key, 0)).toBeNull()
    for (const [badKey, index] of [['../project/file.bin', 0], [key, -1], [key, 0.5]] as const) {
      await expect(second.get(badKey, index)).rejects.toThrow('Invalid file cache key')
      await expect(second.put(badKey, index, new Uint8Array([7]))).rejects.toThrow('Invalid file cache key')
    }
    await expect(second.put(key, 2, new Uint8Array(524_289))).rejects.toThrow('Invalid file range')
    await second.clear(key); expect(await readdir(tempRoot)).toEqual([])
    // What an earlier run left: the chunks its record names are read, nothing else.
    const left = 'cd'.repeat(32)
    await mkdir(join(tempRoot, `open-${left}`), { recursive: true })
    await writeFile(join(tempRoot, `open-${left}`, 'data'), Buffer.concat([head, tail]))
    await writeFile(join(tempRoot, `open-${left}`, 'done'), '1 3\n9')
    expect(await first.get(left, 1)).toEqual(tail)
    expect(await first.get(left, 0)).toBeNull()
    await first.clear(left)
  })
  it('a sink makes the complete chunk file its own: moved, not written again, and no one else\'s', async () => {
    const key = 'ef'.repeat(32), cache = createFileChunkCache(tempRoot), content = new Uint8Array(512 * 1024 + 5).fill(3)
    await cache.put(key, 0, content.subarray(0, 512 * 1024)); await cache.put(key, 1, content.subarray(512 * 1024))
    const staged = (await cache.take!(key, 2))!, inode = await stat(staged)
    const sink = await createFileSink(tempRoot, content.length)
    await sink.adopt!(staged)
    await expect(sink.write(new Uint8Array(1))).rejects.toThrow('Invalid file staging write')
    const file = await sink.commit()
    const adopted = await stat(sink.path())
    expect([adopted.ino, adopted.nlink]).toEqual([inode.ino, 1])
    await expect(stat(staged)).rejects.toMatchObject({ code: 'ENOENT' })
    await cache.clear(key)
    expect(await file.read(512 * 1024 - 1, 3)).toEqual(new Uint8Array([3, 3, 3]))
    await file.dispose()
    // A file that is gone (another read took it, or the key was cleared) leaves the sink as it was: it is written instead.
    const other = await createFileSink(tempRoot, 3)
    await expect(other.adopt!(staged)).rejects.toMatchObject({ code: 'ENOENT' })
    await other.write(new Uint8Array([1, 2, 3]))
    const written = await other.commit()
    expect(await written.read(0, 3)).toEqual(new Uint8Array([1, 2, 3]))
    await written.dispose()
    const short = await createFileSink(tempRoot, content.length + 1)
    await cache.put(key, 0, content.subarray(0, 512 * 1024))
    await expect(short.adopt!(join(tempRoot, `open-${key}`, 'data'))).rejects.toThrow('Incomplete file snapshot')
    await short.abort(); await cache.clear(key)
    expect(await readdir(tempRoot)).toEqual([])
  })
  it('a read that stopped leaves its chunks and nothing open: the next one reads them from the file', async () => {
    const key = '12'.repeat(32), cache = createFileChunkCache(tempRoot), chunk = new Uint8Array([4, 5, 6])
    await cache.put(key, 0, chunk)
    await cache.rest!(key)
    expect((await readdir(join(tempRoot, `open-${key}`))).sort()).toEqual(['data', 'done'])
    expect(await cache.get(key, 0)).toEqual(chunk)
    await cache.clear(key)
    expect(await readdir(tempRoot)).toEqual([])
  })
  it('an agent reading by message gets the file on this disk, with nothing asked of the cloud', async () => {
    const read = createProjectFileReader({ identity, store, accountEnv: () => env, later: dbRecord })
    const never = vi.fn(async () => { throw Error('Network must remain unused') })
    const providers: FileProviders = { local: localProjectFileProvider({ identity, read, store, accountEnv: () => env }), metadata: vi.fn(async () => ({ status: 'ready' as const, revision })), managed: never, ssh: never }
    const file = await createFileResolver(providers)({ message_id: 'message' }, { accountId, actorId: 'agent' })
    if (file.status !== 'ready') throw Error('ready expected')
    expect(await file.read(0, 2)).toEqual(new Uint8Array([83, 83]))
    await file.dispose()
    expect(never).not.toHaveBeenCalled()
  })
  it('a file held on this account\'s other device is read over SSH as the account, for the agent that asked', async () => {
    const never = vi.fn(async () => { throw Error('Network must remain unused') })
    const ssh = vi.fn(async () => ({ size: bytes.length, read: async (offset: number, length: number) => new Uint8Array(bytes.subarray(offset, offset + length)), dispose: async () => {} }))
    const file = await createFileResolver({ local: async () => null, metadata: vi.fn(async () => ({ status: 'ready' as const, revision })), managed: never, ssh })({ message_id: 'message' }, { accountId, actorId: 'agent' })
    if (file.status !== 'ready') throw Error('ready expected')
    await file.read(0, 2); await file.dispose()
    expect(ssh).toHaveBeenCalledWith(revision, expect.objectContaining({ actor: { accountId, actorId: accountId }, reader: { accountId, actorId: 'agent' } }))
  })
  // A revision the reader already knew (a message's file): this machine's bytes of it are read at once, the server asked once behind them.
  it('reads a known revision\'s bytes here before asking, then asks once: content moved on or withdrawn takes them down', async () => {
    const known = { ...revision, source: 'managed-object' as const, item_id: 'remote' }
    const kept = () => ({ size: bytes.length, read: async (offset: number, length: number) => new Uint8Array(bytes.subarray(offset, offset + length)), dispose: vi.fn(async () => {}) })
    const never = vi.fn(async () => { throw Error('Nothing is signed or fetched') })
    const ask = async (answer: FileMetadata | Error, closeFirst = false) => {
      let release!: () => void
      const asked = new Promise<void>(done => { release = done })
      const metadata = vi.fn(async () => { await asked; if (answer instanceof Error) throw answer; return answer })
      const here = vi.fn(async () => kept()), page = new AbortController()
      const file = await createFileResolver({ local: async () => null, here, metadata, managed: never, ssh: never })({ message_id: 'message' }, actor, { lastKnown: known, signal: page.signal })
      if (file.status !== 'ready') throw Error('ready expected')
      expect(await file.read(0, 2)).toEqual(new Uint8Array([83, 83]))
      expect(here).toHaveBeenCalledWith(known.sha256, expect.anything())
      if (closeFirst) { page.abort(); await file.dispose() }
      release()
      return { file, metadata }
    }
    const same = await ask({ status: 'ready', revision: known })
    await expect(same.file.acknowledgement!()).resolves.toBeUndefined()
    expect(same.metadata).toHaveBeenCalledOnce()
    const moved = await ask({ status: 'ready', revision: { ...known, sha256: 'cd'.repeat(32) } })
    await expect(moved.file.acknowledgement!()).rejects.toMatchObject({ reason: 'revision' })
    const gone = await ask({ status: 'gone', sha256: known.sha256 })
    await expect(gone.file.acknowledgement!()).rejects.toMatchObject({ reason: 'gone' })
    // The page closed and the handle let go before the answer came: the question still stands, and its refusal is heard.
    const closed = await ask({ status: 'gone', sha256: known.sha256 }, true)
    await expect(closed.file.acknowledgement!()).rejects.toMatchObject({ reason: 'gone' })
    // Offline: the acknowledgement fails, but not as a refusal: a reader showing the bytes keeps them.
    const offline = await ask(new TypeError('fetch failed'))
    const unanswered = await offline.file.acknowledgement!().then(() => null, (error: unknown) => error)
    expect(unanswered).toBeInstanceOf(TypeError)
    expect(isFileReadRefusal(unanswered)).toBe(false)
    // Bytes that are not here: the file is resolved as ever, asked first.
    const metadata = vi.fn(async () => ({ status: 'gone' as const, sha256: null }))
    expect(await createFileResolver({ local: async () => null, here: async () => null, metadata, managed: never, ssh: never })({ message_id: 'message' }, actor, { lastKnown: known })).toEqual({ status: 'gone', sha256: null })
    expect(never).not.toHaveBeenCalled()
  })
  it('only a refusal is one: offline and timeouts say nothing about bytes already shown', () => {
    for (const refusal of [new FileReadRevokedError('access'), new FileReadRevokedError('revision'), new FileReadRevokedError('expired'), new MissingFileObjectError(), new FileIntegrityError()]) expect(isFileReadRefusal(refusal)).toBe(true)
    for (const transport of [new TypeError('fetch failed'), new Error('File read acknowledgement timed out'), Object.assign(new Error('busy'), { status: 503 })]) expect(isFileReadRefusal(transport)).toBe(false)
  })
  // A held file is read where it is: checked once against its sha, no copy staged; changed after that, it reads no more.
  it('a local probe resolves with no cloud lookup, is lazy, reads the file in place, and refuses bytes of a changed file', async () => {
    const read = vi.fn(reader())
    const never = vi.fn(async () => { throw Error('Network must remain unused') })
    const providers: FileProviders = { local: localProjectFileProvider({ identity, read, store, accountEnv: () => env }), metadata: never, managed: never, ssh: never }
    const file = await createFileResolver(providers)(ref, actor, { localOnly: true })
    expect(file?.status).toBe('ready'); expect(read).not.toHaveBeenCalled(); expect(never).not.toHaveBeenCalled()
    if (file?.status !== 'ready') throw Error('ready expected')
    expect(await file.read(500_000, 100)).toEqual(new Uint8Array(bytes.subarray(500_000, 500_100)))
    expect(await readdir(tempRoot).catch(() => []), 'no copy is staged').toEqual([])
    await writeFile(join(root, 'file.bin'), Buffer.alloc(bytes.length, 0))
    await expect(file.read(0, 100)).rejects.toMatchObject({ name: 'NotReadableError' })
    expect('path' in file).toBe(false); expect('write' in file).toBe(false); expect(never).not.toHaveBeenCalled()
    await file.dispose()
  })
  it('a held file that no longer holds its sha is not opened', async () => {
    await writeFile(join(root, 'file.bin'), Buffer.alloc(bytes.length, 9))
    const never = vi.fn(async () => { throw Error('Network must remain unused') })
    const file = await createFileResolver({ local: localProjectFileProvider({ identity, read: reader(), store, accountEnv: () => env }), metadata: never, managed: never, ssh: never })(ref, actor, { localOnly: true })
    if (file?.status !== 'ready') throw Error('ready expected')
    await expect(file.read(0, 1)).rejects.toThrow('Local file changed')
  })
  it('requires cloud ACL for an agent rather than borrowing the person’s local permission', async () => {
    const provider = localProjectFileProvider({ identity, read: reader(), store, accountEnv: () => env })
    expect(await provider({ ref, actor: { ...actor, actorId: 'agent' } })).toBeNull()
    accountId = 'other'
    expect(await provider({ ref, actor })).toBeNull()
  })
  it.each([[-1, 1], [0.5, 1], [0, 524_289], [700_001, 1]])('rejects rather than clamps invalid range %j/%j', async (offset, length) => {
    await expect(reader()({ ref, offset, length }, 'owner')).rejects.toThrow('Invalid file range')
  })
  it('rejects a caller-selected path, another identity and a symlink escaping the bound root', async () => {
    await expect(reader()({ ref, offset: 0, length: 0, path: '../secret' } as never, 'owner')).rejects.toThrow('Invalid file read request')
    await expect(reader()({ ref, offset: 0, length: 1 }, 'other')).rejects.toThrow('device owner')
    await writeFile(join(home, 'outside'), bytes)
    await rm(join(root, 'file.bin')); await symlink(join(home, 'outside'), join(root, 'file.bin'))
    await expect(reader()({ ref, offset: 0, length: 1 }, 'owner')).rejects.toThrow('outside this workspace')
  })
  it('anchors current metadata, then detects modification, another holder and account changes', async () => {
    // A part asked once the file has changed is refused (parts asked before are of the anchored bytes, and run ahead).
    const source = await openProjectFileSource(revision, request => reader()(request, 'owner'))
    await writeFile(join(root, 'file.bin'), Buffer.alloc(bytes.length, 9))
    await expect(source.read(0, 1)).rejects.toThrow('changed during read')
    // The database names another device as the file's holder now: this one answers for it no more.
    revision = { ...revision, host_device_id: 'other-device' }
    await expect(reader()({ ref, offset: 0, length: 0 }, 'owner')).rejects.toThrow('unavailable')
    accountId = 'other'
    await expect(reader()({ ref, offset: 0, length: 0 }, 'owner')).rejects.toThrow('device owner')
  })
  it('creates private bounded staging, does not publish partial data, cleans an abort, and refuses a same-size SHA change', async () => {
    const sink = await createFileSink(tempRoot, 2)
    await sink.write(new Uint8Array([1]))
    await expect(sink.commit()).rejects.toThrow('Incomplete')
    await expect(sink.blob()).rejects.toThrow('not committed')
    await expect(sink.write(new Uint8Array([1, 2]))).rejects.toThrow('Invalid')
    const [dir] = await readdir(tempRoot)
    expect((await stat(join(tempRoot, dir!))).mode & 0o777).toBe(0o700)
    await sink.abort(); expect(await readdir(tempRoot)).toEqual([])
    // Bytes of the right size that are not the file's sha are refused whole, and nothing is left staged.
    await writeFile(join(root, 'file.bin'), Buffer.alloc(bytes.length, 9))
    const changed = await openProjectFileSource(revision, request => reader()(request, 'owner'))
    await expect(copyVerifiedFile(revision, changed, await createFileSink(tempRoot, revision.size_bytes))).rejects.toThrow('SHA-256 mismatch')
    expect(await readdir(tempRoot)).toEqual([])
  })
})

describe('the owner’s already-held SSH link', () => {
  it.each(['absent', 'other-account', 'agent'])('does not attach when %s', async kind => {
    const links = { owned: vi.fn(async () => kind !== 'absent'), open: vi.fn(), protocol: () => 18, hold: vi.fn(), tap: vi.fn(), send: vi.fn() }
    const who = kind === 'other-account' ? { accountId: 'other', actorId: 'other' } : kind === 'agent' ? { ...actor, actorId: 'agent' } : actor
    expect(await ownSshFileProvider(links)(revision, { ref, actor: who })).toBeNull()
    expect(links.tap).not.toHaveBeenCalled(); expect(links.send).not.toHaveBeenCalled(); expect(links.open).not.toHaveBeenCalled()
  })
  // @@@one-retry-layer: opening the link is under the file reads' one retry budget; the preview no longer reads it again.
  it('asks again for a machine not reachable for a moment, under the file reads\' retry budget; a sign-in it needs is said at once', async () => {
    vi.useFakeTimers()
    try {
      const links = (reason: string) => ({ owned: vi.fn(async () => true), open: vi.fn(async () => ({ ok: false as const, reason })), protocol: () => 21, hold: vi.fn(() => () => undefined), tap: vi.fn(), send: vi.fn() })
      const signIn = links('signInRequired')
      await expect(ownSshFileProvider(signIn as never)(revision, { ref, actor })).rejects.toThrow('not available (signInRequired)')
      expect(signIn.open).toHaveBeenCalledTimes(1)
      const away = links('unreachable'), stop = new AbortController()
      const read = ownSshFileProvider(away as never)(revision, { ref, actor, signal: stop.signal })
      read.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(away.open.mock.calls.length).toBeGreaterThan(1)
      stop.abort(new Error('closed'))
      await expect(read).rejects.toThrow()
    } finally { vi.useRealTimers() }
  })
})

describe('a file this device keeps goes up when someone asks for it', () => {
  /** The ask as the server sends it on this device's channel: the file, its bytes, and where this device keeps it. */
  const notice = (change: Record<string, unknown> = {}) => ({ item_id: 'item', chat_id: 'group', sha256: revision.sha256, size_bytes: revision.size_bytes,
    host_project_id: 'project', host_root: root, relative_path: 'file.bin', ...change })
  /** The attachments function, as the device's own account: an upload plan for bytes it already stores, and the settle route. */
  function fixture() {
    const calls: string[] = [], settled: Record<string, unknown>[] = [], planned: Record<string, unknown>[] = []
    const network = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const route = String(input).split('/').at(-1)!, body = JSON.parse(String(init!.body))
      calls.push(route)
      if (route === 'upload') {
        planned.push(body)
        expect(body).toMatchObject({ sha256: revision.sha256, size_bytes: revision.size_bytes, chat_id: 'group', as: 'owner' })
        return Response.json({ status: 'stored', staging_key: 'direct/owner/stored', url: '', fields: {}, max_bytes: revision.size_bytes })
      }
      if (route === 'file-upload-settle') { settled.push(body); return Response.json({ status: 'stored', item_id: body.item_id, updated_at: '2026-12-03T00:00:00Z' }) }
      throw new Error(`Unexpected request ${route}`)
    })
    const rpc = vi.fn(async () => { throw new Error('The upload is settled through the attachments function') })
    const access = createDesktopFileAccess({ auth: async () => ({ userId: 'owner', accessToken: 'memory-only-token' }), links: () => null, tempRoot,
      fetch: network as typeof fetch, rpc, env, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings: noSettings })
    return { upload: access.uploadHeld, calls, settled, rpc, planned }
  }
  beforeEach(async () => { await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device') })

  it('uses the ordinary uploader for a managed room even when the device keeps other files here', async () => {
    const { resetInstallationCapabilitiesForTest } = await import('@gugu/core/cloud/optionalServices')
    resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['managed_host']) })
    const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => args.p_chat === 'managed')
    const files = createDesktopFileAccess({
      auth: async () => ({ userId: 'owner', accessToken: 'memory-only-token' }), links: () => null, tempRoot,
      fetch: (() => { throw new Error('Unexpected upload') }) as typeof fetch, rpc,
      env, home, accountEnv: () => env, downloads: join(home, 'Downloads'),
      settings: settingsRow(() => ({ device_file_upload: { 'host-device': false } })).client,
    })
    await expect(files.publish.local('managed', 'owner')).resolves.toBe(false)
    await expect(files.publish.local('ordinary', 'owner')).resolves.toBe(true)
    await expect(files.publish('managed', { name: 'x', path: '/no/local/copy', size: 1, contentType: 'text/plain' }, '', 'agent')).resolves.toBeNull()
    expect(rpc).toHaveBeenLastCalledWith('file_storage_required', { p_chat: 'managed', p_as: 'agent' })
    rpc.mockRejectedValueOnce(new Error('account refused'))
    await expect(files.publish.local('managed', 'owner')).rejects.toThrow('account refused')
  })

  it('a video it keeps goes up typed as one (by its name), so a reader can stream it (@@@upload-type)', async () => {
    await writeFile(join(root, 'clip.mp4'), bytes)
    const f = fixture()
    await f.upload(notice({ relative_path: 'clip.mp4' }))
    expect(f.planned).toEqual([expect.objectContaining({ content_type: 'video/mp4' })])
    expect(f.settled).toHaveLength(1)
  })

  it('reads the file where the ask says it is, sends it with the ordinary uploader and settles it on the file', async () => {
    const f = fixture()
    await f.upload(notice())
    expect(f.calls).toEqual(['upload', 'file-upload-settle'])
    expect(f.settled).toEqual([{ item_id: 'item', staging_key: 'direct/owner/stored' }])
    expect(f.rpc).not.toHaveBeenCalled()
  })
  it('a file in this device\'s own store is read there', async () => {
    const kept = join(home, 'project-files', 'sent')
    await mkdir(kept, { recursive: true }); await writeFile(join(kept, 'file.bin'), bytes)
    const f = fixture()
    await f.upload(notice({ host_project_id: 'device-store', host_root: null, relative_path: 'sent/file.bin' }))
    expect(f.settled).toHaveLength(1)
  })
  it('two asks at once are one upload', async () => {
    const f = fixture()
    await Promise.all([f.upload(notice()), f.upload(notice())])
    expect(f.calls).toEqual(['upload', 'file-upload-settle'])
  })
  it.each([
    ['a project root that is not known', { host_root: null }, 'is not known'],
    ['bytes that are not the file\'s', { sha256: 'cd'.repeat(32) }, 'Local file changed'],
    ['another size', { size_bytes: 3 }, 'Local file changed'],
    ['a path out of its root', { relative_path: '../outside' }, 'Invalid local file revision'],
    ['no file', { item_id: undefined }, 'Invalid held file upload request'],
  ] as const)('refuses an ask with %s, uploading nothing', async (_, change, message) => {
    const f = fixture()
    await expect(f.upload(notice(change))).rejects.toThrow(message)
    expect(f.calls).toEqual([])
  })
})

describe('where this device keeps what it sends: its own setting, read at each send', () => {
  const access = (settings: (accessToken: string) => SettingsTableClient, accountEnv: NodeJS.ProcessEnv = env) => createDesktopFileAccess({
    auth: async () => ({ userId: 'owner', accessToken: 'memory-only-token' }), links: () => null, tempRoot,
    fetch: (() => { throw new Error('Network must remain unused') }) as typeof fetch, rpc: async () => { throw new Error('Nothing is published by planning') },
    env: accountEnv, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings })
  beforeEach(async () => { await writeDeviceIdCache(deviceFile(env, 'owner'), 'host-device') })

  it('a desktop uploads by default, keeps once its own choice says so, and reads the row afresh each time', async () => {
    let config: Record<string, unknown> | null = null
    const { client, reads } = settingsRow(() => config)
    const files = access(client)
    await expect(files.publish.local()).resolves.toBe(false)
    config = { device_file_upload: { 'host-device': false, 'other-device': true } }
    await expect(files.publish.local()).resolves.toBe(true)
    config = { device_file_upload: { 'host-device': true } }
    await expect(files.publish.local()).resolves.toBe(false)
    expect(reads.mock.calls).toEqual([['memory-only-token'], ['memory-only-token'], ['memory-only-token']])
  })

  it('a server reached over SSH keeps by default; one reached by tunnel uploads; its own choice wins either way', async () => {
    const accountData = join(home, 'server-account')
    await mkdir(accountData)
    const serverEnv = { ...env, GUGU_TASK_HOST_USER_DATA: accountData }
    let config: Record<string, unknown> = {}
    const files = access(settingsRow(() => config).client, serverEnv)
    await writeFile(join(accountData, 'connect-via.json'), JSON.stringify({ via: 'ssh', at: '2026-12-02T00:00:00Z' }))
    await expect(files.publish.local()).resolves.toBe(true)
    config = { device_file_upload: { 'host-device': true } }
    await expect(files.publish.local()).resolves.toBe(false)
    config = {}
    await writeFile(join(accountData, 'connect-via.json'), JSON.stringify({ via: 'tunnel', at: '2026-12-02T00:00:00Z' }))
    await expect(files.publish.local()).resolves.toBe(false)
    config = { device_file_upload: { 'host-device': false } }
    await expect(files.publish.local()).resolves.toBe(true)
  })

  it('a malformed choice is no choice: the device default applies', async () => {
    const files = access(settingsRow(() => ({ device_file_upload: { 'host-device': 'keep' } })).client)
    await expect(files.publish.local()).resolves.toBe(false)
  })

  it('a row that cannot be read, or no account, stops the send loudly instead of guessing', async () => {
    const unreachable = () => ({ from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'fetch failed' } }) }) }) }) }) }) as unknown as SettingsTableClient
    await expect(access(unreachable).publish.local()).rejects.toThrow('fetch failed')
    const signedOut = createDesktopFileAccess({ auth: async () => null, links: () => null, tempRoot,
      fetch: fetch, rpc: async () => null, env, home, accountEnv: () => env, downloads: join(home, 'Downloads', '咕咕'), settings: noSettings })
    await expect(signedOut.publish.local()).rejects.toThrow('not signed in')
  })
})
