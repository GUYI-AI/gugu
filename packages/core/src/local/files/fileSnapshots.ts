import { requireAgentFileAccess, requireAgentFileTreeAccess } from '../state/agentFileBoundary'
import { constants, openAsBlob, createReadStream } from 'node:fs'
import { chmod, copyFile, link, mkdir, mkdtemp, open, readdir, readFile, rename, rm, rmdir, stat, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { FileSink } from '../../shared/fileDigest'
import { FILE_CHUNK_BYTES, FileIntegrityError, requireFileRange, requireFileRevision } from '../../shared/fileResolver'
import type { FileChunkCache } from '../../shared/fileCache'
import { byteBudget, trimToBytes, type BudgetRole } from '../../shared/byteBudget'
import { createHash, randomUUID } from 'node:crypto'
import { attachmentDownloadName, nameRoom } from '../../shared/attachmentDownloadName.mjs'
import { cloudFileProviders } from '../../cloud/fileProviders'
import { createFileResolver, openFileBytes, type FileBytes, type FileProviders, type FileContext, type FileHandle, type FileRevision, type SavedFile } from '../../shared/fileResolver'
import type { AttachmentsEndpoint } from '../../cloud/attachmentsApi'
import { coreLogger } from '../../log'
import { promisify } from 'node:util'
import { execFile } from '../childProcess'
import { homePath } from '../state/localData'
const clone = promisify(execFile)
/** `source` at `target`, where nothing is yet: an APFS clone when the filesystem can, else a copy. */
export async function copySnapshot(source: string, target: string) {
  source = await requireAgentFileAccess(source)
  target = await requireAgentFileAccess(target)
  if (process.platform === 'darwin') {
    try { await clone('/bin/cp', ['-c', '-n', source, target]); return }
    catch (error) {
      const failure = error as { code?: string | number; stderr?: string }
      if (failure.code !== 1) throw error
      // cp cannot distinguish unsupported cloning from ordinary I/O errors. The exclusive copy below still throws
      // for missing/unreadable sources or a full disk; it succeeds when only cloning was unavailable.
      coreLogger('file-clone').warn({ err: error, stderr: failure.stderr }, 'Could not clone the file; copying it')
      await rm(target, { force: true })
    }
  }
  // Node's FICLONE silently copies on macOS; use cp above for APFS clones. Other platforms keep the existing behavior.
  await copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
}

const cleanupRemoteFileDirectory = async (directory: string) => rm(await requireAgentFileTreeAccess(directory), { recursive: true, force: true })
export const privateFilePart = (directory: string) => join(directory, `${randomUUID()}.part`)
/**
 * @@@positional-chunks - a read's chunks are kept in one file, `<temp>/open-<key>/data`, each written once at its own
 * offset (`index * FILE_CHUNK_BYTES`): the connections of a read write at the same time, with no file made or renamed
 * per chunk and no queue between them. `done` beside it lists the chunks that are there, for a read that stopped to go
 * on from them. A chunk is never written twice: a second put of one must bring the same bytes, so what a reader hashed
 * is what the file holds. Complete, the file is handed over whole (`take`): out of the cache, to one taker.
 */
type StagedChunks = {
  data: Awaited<ReturnType<typeof open>>; done: Awaited<ReturnType<typeof open>>; root: string
  lengths: Map<number, number>; writing: Map<number, Promise<void>>
  /** What is reading or writing now, and whether the file was let go of meanwhile: letting go waits for the former. */
  active: Set<Promise<unknown>>; gone: boolean; closed: boolean
}
// Cache instances in one process share directories: one open file per key, whoever asks.
const stagedChunks = new Map<string, StagedChunks>()
// Opening a key's file and letting go of it take turns: the directory must not go from under an open's path checks.
const stagedTurns = new Map<string, Promise<unknown>>()
function stagedTurn<T>(name: string, turn: () => Promise<T>): Promise<T> {
  const result = (stagedTurns.get(name) ?? Promise.resolve()).then(turn)
  const tail = result.then(() => {}, () => {})
  stagedTurns.set(name, tail)
  void tail.then(() => { if (stagedTurns.get(name) === tail) stagedTurns.delete(name) })
  return result
}
/** The open chunk file of `name` (`directory`, its parent normalized); `create`: made when there is none yet. */
async function stagedIn(name: string, directory: string, create: boolean): Promise<StagedChunks | null> {
  return stagedChunks.get(name) ?? stagedTurn(name, async () => {
    const already = stagedChunks.get(name)
    if (already) return already
    const root = await requireAgentFileAccess(directory), path = await requireAgentFileAccess(join(root, 'data'))
    if (!create && !await stat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error })) return null
    await mkdir(root, { recursive: true, mode: 0o700 })
    const record = join(root, 'done'), lengths = new Map<number, number>()
    const recorded = await readFile(record, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })
    for (const line of recorded.split('\n')) {
      const [index, length] = line.split(' ').map(Number)
      if (!line || !Number.isSafeInteger(index) || !Number.isSafeInteger(length)) continue
      requireFileRange(FILE_CHUNK_BYTES, 0, length!); lengths.set(index!, length!)
    }
    const staged: StagedChunks = {
      data: await open(path, constants.O_RDWR | constants.O_CREAT, 0o600), done: await open(record, 'a', 0o600), root,
      lengths, writing: new Map(), active: new Set(), gone: false, closed: false,
    }
    stagedChunks.set(name, staged)
    return staged
  })
}
/**
 * Lets go of `name`'s open file, in its turn: whoever is using it finishes, then it is closed and `then` runs (remove
 * it, move it away, or nothing: the chunks stay on disk for a later read). Whoever asks for the key next opens it again.
 */
function stagedLetGo<T>(name: string, then: () => Promise<T>, only?: StagedChunks): Promise<T> {
  const letGo = (staged: StagedChunks) => { staged.gone = true; if (stagedChunks.get(name) === staged) stagedChunks.delete(name) }
  const open_ = only ?? stagedChunks.get(name)
  if (open_) letGo(open_)
  return stagedTurn(name, async () => {
    // One opened while this waited its turn is let go of too.
    const staged = only ?? open_ ?? stagedChunks.get(name)
    if (staged) letGo(staged)
    if (staged && !staged.closed) {
      staged.closed = true
      await Promise.allSettled([...staged.active]); await staged.data.close(); await staged.done.close()
    }
    return then()
  })
}
/** `use` the open file, unless it was let go of meanwhile (`GONE`: the caller looks for the file again). */
const GONE = Symbol('gone')
async function withStaged<T>(staged: StagedChunks, use: () => Promise<T>): Promise<T | typeof GONE> {
  if (staged.gone) return GONE
  const using = use()
  staged.active.add(using)
  try { return await using } finally { staged.active.delete(using) }
}
const readStaged = async (staged: StagedChunks, index: number): Promise<Uint8Array> => {
  const bytes = new Uint8Array(staged.lengths.get(index)!)
  for (let read = 0; read < bytes.length;) {
    const { bytesRead } = await staged.data.read(bytes, read, bytes.length - read, index * FILE_CHUNK_BYTES + read)
    if (!bytesRead) throw new Error('Invalid cached file chunk')
    read += bytesRead
  }
  return bytes
}

async function writeStagedChunk(staged: StagedChunks, index: number, bytes: Uint8Array): Promise<void> {
  // One writer per chunk: whoever comes second waits, then brings the same bytes or is refused.
  await staged.writing.get(index)?.catch(() => undefined)
  if (staged.lengths.has(index)) {
    const kept = await readStaged(staged, index)
    if (kept.length !== bytes.length || Buffer.compare(kept, bytes)) throw new FileIntegrityError('Cached file chunk')
    return
  }
  const written = (async () => {
    const at = index * FILE_CHUNK_BYTES
    for (let wrote = 0; wrote < bytes.length;) {
      wrote += (await staged.data.write(bytes, wrote, bytes.length - wrote, at + wrote)).bytesWritten
    }
    await staged.done.appendFile(`${index} ${bytes.length}\n`)
    staged.lengths.set(index, bytes.length)
  })()
  staged.writing.set(index, written)
  try { await written } finally { staged.writing.delete(index) }
}

/** Raw resumable chunks share the existing private open-file cache and its stale-directory cleanup. */
export function createFileChunkCache(tempRoot: string): FileChunkCache {
  // Normalize the stable parent, not the removable child: aliases of one cache share the file.
  let parent: Promise<string> | undefined
  const place = async (key: string, index = 0) => {
    if (!/^(?:[0-9a-f]{32}|[0-9a-f]{64})$/.test(key) || !Number.isSafeInteger(index) || index < 0) throw new Error('Invalid file cache key')
    parent ??= requireAgentFileAccess(tempRoot)
    return { name: join(await parent, `open-${key}`), directory: join(tempRoot, `open-${key}`) }
  }
  return {
    async get(key, index) {
      const { name, directory } = await place(key, index)
      for (;;) {
        const staged = await stagedIn(name, directory, false)
        if (!staged) return null
        const found = await withStaged(staged, async () => {
          await staged.writing.get(index)?.catch(() => undefined)
          return staged.lengths.has(index) ? readStaged(staged, index) : null
        })
        if (found !== GONE) return found
      }
    },
    async put(key, index, bytes) {
      requireFileRange(FILE_CHUNK_BYTES, 0, bytes.length)
      const { name, directory } = await place(key, index)
      for (;;) {
        const staged = (await stagedIn(name, directory, true))!
        const put = await withStaged(staged, () => writeStagedChunk(staged, index, bytes))
        if (put !== GONE) return
      }
    },
    async clear(key) {
      const { name, directory } = await place(key)
      await stagedLetGo(name, () => cleanupRemoteFileDirectory(directory))
    },
    async rest(key) {
      const { name } = await place(key)
      await stagedLetGo(name, async () => {})
    },
    async take(key, chunks) {
      const { name, directory } = await place(key)
      const staged = await stagedIn(name, directory, false)
      if (!staged || staged.gone || staged.lengths.size !== chunks) return null
      for (let index = 0; index < chunks; index++) if (!staged.lengths.has(index)) return null
      // Under a name of its own, with its record gone: whoever asks for this key next starts a new file.
      const taken = join(staged.root, `${randomUUID()}.taken`)
      return stagedLetGo(name, async () => {
        // Cleared while this waited its turn: there is nothing to hand over.
        const moved = await rename(join(staged.root, 'data'), taken).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false })
        if (moved) await rm(join(staged.root, 'done'), { force: true })
        return moved ? taken : null
      }, staged)
    },
  }
}

/**
 * A file's folder wherever it is kept by content (the store, the cache, a sent file's copy): the first 32 hex of its sha, 128 bits, so that a path into it fits the 259
 * Windows allows. Its bytes are still checked against the whole sha.
 */
export const shaFolder = (sha256: string) => sha256.slice(0, 32)

/**
 * This machine's one home for the bytes agents read: `<home>/file-store/<shaFolder>/<name>`. One sha's bytes never change, so
 * one sha is stored once, whoever asked and whatever it was called; a second name is a hard link to the same bytes.
 * Read-only, because it is shared: an agent that wants to change a file copies it. That does not make a change impossible
 * (the owner of a file can clear the flag), so every hand-out checks the hash and replaces a file that no longer holds its sha.
 */
export const fileStoreDirectory = (guguHome: string) => homePath(guguHome, 'file-store')
const STORED_FILE_MODE = 0o444
const storeLog = coreLogger('file-store')

// @@@file-sinks - a read in flight is staged in a private `read-*` directory under the temp root, owned by the one process
// that made it and removed when its read is let go. A process killed outright cannot let go: a sink older than the running
// process is such a leftover, which startup removes whatever its age (resumable chunk caches, `open-*`, keep their own lifetime).
const FILE_SINK_PREFIX = 'read-'

/** Removes the sinks of processes that are gone: every sink made before `startedAt`, this process's start. */
export async function cleanupOrphanedFileSinks(tempRoot: string, startedAt: number): Promise<void> {
  const entries = await readdir(tempRoot, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  await Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.startsWith(FILE_SINK_PREFIX)).map(async entry => {
    const directory = join(tempRoot, entry.name)
    if ((await stat(directory)).mtimeMs < startedAt) await cleanupRemoteFileDirectory(directory)
  }))
}

/** A private bounded staging file. Only a committed, read-only snapshot can leave this sink. */
export async function createFileSink(tempRoot: string, size: number, destination?: string): Promise<FileSink & { blob(): Promise<Blob>; path(): string }> {
  requireFileRange(size, 0, 0)
  await requireAgentFileAccess(tempRoot)
  if (destination) await requireAgentFileAccess(destination)
  await mkdir(tempRoot, { recursive: true, mode: 0o700 })
  const directory = destination ? dirname(destination) : await mkdtemp(join(tempRoot, FILE_SINK_PREFIX))
  await requireAgentFileTreeAccess(directory)
  await chmod(directory, 0o700)
  const partial = destination ? privateFilePart(directory) : join(directory, 'data.part'), path = destination ?? join(directory, 'data')
  await requireAgentFileAccess(partial)
  let handle = await open(partial, 'wx', 0o600)
  let written = 0, committed = false, disposed = false
  const dispose = async () => {
    if (disposed) return
    disposed = true
    try { await handle.close() } finally { if (destination) await rm(partial, { force: true }); else await cleanupRemoteFileDirectory(directory) }
  }
  return {
    async write(bytes) {
      if (committed || disposed || bytes.length > size - written) throw new Error('Invalid file staging write')
      await requireAgentFileAccess(partial)
      await handle.writeFile(bytes)
      written += bytes.length
    },
    async commit() {
      if (committed || disposed || written !== size) throw new Error('Incomplete file snapshot')
      await handle.sync()
      await handle.close()
      await requireAgentFileAccess(partial)
      await chmod(partial, destination ? 0o600 : 0o400)
      await requireAgentFileAccess(path)
      await rename(partial, path)
      handle = await open(path, 'r')
      committed = true
      return { size, dispose, async read(offset, length) {
        requireFileRange(size, offset, length)
        if (disposed) throw new Error('File snapshot is disposed')
        await requireAgentFileAccess(path)
        const bytes = new Uint8Array(length)
        let received = 0
        while (received < length) {
          const result = await handle.read(bytes, received, length - received, offset + received)
          if (!result.bytesRead) throw new Error('File snapshot was truncated')
          received += result.bytesRead
        }
        return bytes
      } }
    },
    abort: dispose,
    // The file becomes this sink's own, moved under its private name (copied where the two are on different volumes):
    // nothing is written twice, and nothing else has it. `ENOENT`: it is gone, and this sink is as it was.
    async adopt(staged) {
      if (committed || disposed || written) throw new Error('Invalid file staging adoption')
      if ((await stat(await requireAgentFileAccess(staged))).size !== size) throw new Error('Incomplete file snapshot')
      await handle.close()
      try {
        await rename(staged, partial).catch(async error => {
          if (error.code !== 'EXDEV') throw error
          await copyFile(staged, partial); await rm(staged)
        })
        written = size
      } finally { handle = await open(partial, 'r+') }
    },
    path() { if (!committed || disposed) throw new Error('File snapshot is not committed'); return path },
    async blob() {
      if (!committed || disposed) throw new Error('File snapshot is not committed')
      return openAsBlob(await requireAgentFileAccess(path))
    },
  }
}

/** All Node hosts configure the same resolver; desktop adds its existing local and held-SSH providers. */
export function createNodeFileResolver(root: string, endpoint: (context: FileContext) => Promise<AttachmentsEndpoint>) {
  const providers: FileProviders = { ...cloudFileProviders({ endpoint, cache: createFileChunkCache(root), sink: size => createFileSink(root, size) }), local: async () => null, ssh: async () => null }
  providers.saveTo = createFileSaver(providers)
  return createFileResolver(providers)
}

/** Where `directory` keeps the file of `sha256`: its hash folder, under as much of its name as the path leaves. */
function storedFilePath(directory: string, sha256: string, name: string): string {
  const folder = join(directory, shaFolder(sha256))
  return join(folder, attachmentDownloadName(name, nameRoom(folder)))
}

/** Downloads consume the authorized source into one final file. Random-read consumers keep snapshots. */
export function createFileSaver(providers: FileProviders): NonNullable<FileProviders['saveTo']> {
  return async (revision, context, directory, name, store = false) => {
    const path = storedFilePath(directory, revision.sha256, name)
    await requireAgentFileAccess(path)
    const saved: SavedFile = { file_path: path, file_name: name, size_bytes: revision.size_bytes, sha256: revision.sha256, content_type: revision.content_type, ...(store ? { read_only: true as const } : {}) }
    const target = dirname(path)
    const holds = async (file: string) => {
      const existing = await stat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error })
      if (!existing?.isFile() || existing.size !== revision.size_bytes) return false
      const hash = createHash('sha256')
      for await (const bytes of createReadStream(await requireAgentFileAccess(file))) { context.signal?.throwIfAborted(); hash.update(bytes) }
      context.signal?.throwIfAborted()
      return hash.digest('hex') === revision.sha256
    }
    // A file that does not hold this sha may be someone's work: it moves aside, it is never deleted.
    const moveAside = async (file: string) => {
      // A short folder of its own: the file moved there must not end on a longer path than it had.
      await mkdir(join(directory, '.changed'), { recursive: true, mode: 0o700 })
      const aside = await mkdtemp(join(directory, '.changed', 'x'))
      const moved = await rename(file, join(aside, basename(file))).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
      if (moved) storeLog.warn({ sha256: revision.sha256, name: basename(file), aside }, 'stored file no longer holds its sha: moved aside')
      else await rmdir(aside)
    }
    if (await holds(path)) {
      if (store) await chmod(path, STORED_FILE_MODE)
      return saved
    }
    if (store) {
      // Under this sha, every name that no longer holds it (someone cleared the flag and edited it; hard-linked names change
      // together) is moved aside, not deleted: it may be an agent's work. One that still holds it gives this name its bytes.
      let good: string | null = null
      for (const name of await readdir(target).catch(error => { if (error.code === 'ENOENT') return [] as string[]; throw error })) {
        const same = join(target, name)
        if (name.endsWith('.part')) continue
        if (await holds(same)) { good ??= same; continue }
        // Only the name being handed out has to move now. Another that is open and locked (Windows) waits for its own hand-out.
        await moveAside(same).catch(error => {
          if (same === path) throw error
          storeLog.warn({ sha256: revision.sha256, name, code: error.code }, 'stored file no longer holds its sha: could not move it aside')
        })
      }
      // A filesystem without hard links (exFAT, some network drives) stores this name as its own copy, below.
      if (good && await link(await requireAgentFileAccess(good), path).then(() => true, error => error.code === 'EEXIST')) {
        await chmod(path, STORED_FILE_MODE)
        return saved
      }
    }
    await mkdir(target, { recursive: true, mode: 0o700 })
    // The store commits by a link from a private name: two agents saving one new file both succeed, where a rename onto the
    // other's read-only file fails on Windows.
    const written = store ? await requireAgentFileAccess(privateFilePart(target)) : path
    // Bytes this machine already has (its file cache, a file it keeps) are cloned into the store, not read again: where
    // the filesystem shares blocks (APFS, btrfs, XFS, ReFS) the store's name takes no more room.
    const own = store && revision.sha256 ? await providers.here?.(revision.sha256, context) : null
    const sink = own?.path ? null : await createFileSink(target, revision.size_bytes, written)
    try {
      if (own?.path) {
        try { await copySnapshot(own.path, written) } finally { await own.dispose() }
        if (!await holds(written)) throw new Error('This machine\'s copy changed while it was saved')
      } else {
        await own?.dispose()
        const bytes = await openFileBytes(providers, revision, { ...context, download: true }, undefined, sink!)
        await bytes.dispose()
      }
      if (store) {
        await chmod(written, STORED_FILE_MODE)
        const placed = () => link(written, path).then(() => true, error => error.code === 'EEXIST' ? holds(path) : null)
        let done = await placed()
        if (done === false) { await moveAside(path); done = await placed() }
        if (done === null) {
          if (!await holds(path)) {
            await moveAside(path)
            await rename(written, path).catch(async error => { if (!await holds(path)) throw error })
          }
        } else if (!done) throw new Error('The stored file changed while it was saved')
        // Windows clears the read-only flag on the file to delete a name of it, and the published name shares that file.
        await rm(written, { force: true })
        await chmod(path, STORED_FILE_MODE)
      }
      return saved
    } catch (error) {
      await sink?.abort()
      if (store) await rm(written, { force: true })
      await rmdir(target).catch(failure => { if (!['ENOENT', 'ENOTEMPTY'].includes(failure.code)) throw failure })
      throw error
    } finally {
      if (store) await rm(written, { force: true })
    }
  }
}

/** Export only complete original bytes, with the existing portable filename and atomic replacement. */
export async function saveFileHandle(file: FileHandle, directory: string, name = file.revision.file_name, store = false): Promise<SavedFile> {
  const destination = storedFilePath(directory, file.revision.sha256, name)
  await requireAgentFileAccess(destination)
  if (file.saveTo) return file.saveTo(directory, name, store)
  if (store) await rm(destination, { force: true })
  const saved = await writeFileHandle(file, destination)
  if (store) await chmod(saved.file_path, STORED_FILE_MODE)
  return { ...saved, file_name: name, ...(store ? { read_only: true as const } : {}) }
}

/** Save into this machine's file store (`fileStoreDirectory`). */
export const saveToFileStore = (file: FileHandle, guguHome: string, name = file.revision.file_name) => saveFileHandle(file, fileStoreDirectory(guguHome), name, true)

export type PublishFile = (partial: string) => Promise<void>

/**
 * The one way a file is written where someone says: `fill` makes it under a private name beside `path`; it is then given
 * `mode`, synced and renamed into place for an explicit save. An external open publishes the staged bytes itself
 * under an exclusively acquired name instead. In either case a failed write removes the private file.
 */
export async function writeFileAt(path: string, mode: number, fill: (partial: string) => Promise<void>, publish?: PublishFile): Promise<void> {
  const target = dirname(path), partial = privateFilePart(target)
  // @@@published-name-check - A publisher checks each name it takes under its own lock. Here, outside it, another open
  // may have `path` moved aside between the check's lstat and realpath, so only its folder is checked.
  const named = publish ? target : path
  let createdDirectory: string | undefined
  try {
    await requireAgentFileAccess(named)
    createdDirectory = await mkdir(target, { recursive: true, mode: 0o700 })
    await requireAgentFileAccess(partial)
    await fill(partial)
    await chmod(partial, mode)
    const written = await open(partial, 'r+')
    try { await written.sync() } finally { await written.close() }
    await requireAgentFileAccess(named)
    if (publish) { await publish(partial); await rm(partial) }
    else await rename(partial, path)
  } catch (error) {
    await rm(partial, { force: true })
    if (createdDirectory === target) await rmdir(target).catch(failure => { if (!['ENOENT', 'ENOTEMPTY'].includes(failure.code)) throw failure }); throw error
  }
}

/**
 * A trusted native save dialog may select an exact destination; the original still verifies before atomic rename. `mode`:
 * private by default; a file the person saves for themselves is `0o644`, as a browser saves it.
 */
export async function writeFileHandle(file: FileHandle, path: string, mode = 0o600) {
  const hash = createHash('sha256'); let size = 0, observedSha = ''
  try {
    requireFileRevision(file.revision)
    await writeFileAt(path, mode, async partial => {
      const output = await open(partial, 'wx', mode)
      try {
        for await (const chunk of file.stream()) {
          size += chunk.length
          if (size > file.revision.size_bytes) throw new Error('File export size changed')
          hash.update(chunk); await output.writeFile(chunk)
        }
      } finally { await output.close() }
      // Checked before it is given its name: bytes that are not the pinned ones never appear at `path`.
      observedSha = hash.digest('hex')
      const { size_bytes: expected, sha256: pinned } = file.revision
      if (size !== expected || observedSha !== pinned) throw new FileIntegrityError('File export')
    })
    return { file_path: path, file_name: basename(path), size_bytes: size, sha256: observedSha, content_type: file.revision.content_type }
  }
  finally { await file.dispose() }
}
/** Bytes already verified (this machine's copy of a file), written the same way. */
export async function writeFileBytes(bytes: Pick<FileBytes, 'size' | 'read'>, path: string, mode: number, publish?: PublishFile): Promise<void> {
  await writeFileAt(path, mode, async partial => {
    const output = await open(partial, 'wx', mode)
    try {
      for (let offset = 0; offset < bytes.size; offset += FILE_CHUNK_BYTES) {
        await output.writeFile(await bytes.read(offset, Math.min(FILE_CHUNK_BYTES, bytes.size - offset)))
      }
    } finally { await output.close() }
  }, publish)
}

async function completeCopyPaths(directory: string, sha256: string): Promise<string[]> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid stored file SHA-256')
  const held = await requireAgentFileAccess(join(directory, shaFolder(sha256)))
  const names = await readdir(held).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  return names.filter(name => !name.endsWith('.part')).map(name => join(held, name))
}

/** Where the file store holds a complete file, verified against the requested digest. */
async function verifiedCopy(directory: string, sha256: string): Promise<string | null> {
  for (const candidate of await completeCopyPaths(directory, sha256)) {
    const path = await requireAgentFileAccess(candidate)
    if (!(await stat(path)).isFile()) continue
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    if (hash.digest('hex') === sha256) return path
  }
  return null
}
/** A verified original already held by this device; partial or changed files cannot resume an upload. */
async function storedCopy(guguHome: string, sha256: string): Promise<{ path: string; blob: Blob } | null> {
  const path = await verifiedCopy(fileStoreDirectory(guguHome), sha256)
  return path ? { path, blob: await openAsBlob(path) } : null
}

/**
 * What this desktop's window read over the network: `<home>/file-cache/<shaFolder>/<name>`, beside the file store and laid
 * out like it. Unlike the store it is only a cache: nothing here is anyone's only copy and no path into it is handed out
 * (the store also holds files this machine sent and files agents were given by path), so it has a byte budget, and past it
 * the copies used longest ago are dropped (`trimToBytes`, the page cache's own rule). Whoever reads a copy holds it
 * until it lets go (`dispose`): a copy being read, or being written, is never dropped.
 */
export const fileCacheDirectory = (guguHome: string) => homePath(guguHome, 'file-cache')
const FILE_CACHE_BYTES = 10 * 1024 ** 3
/**
 * Where the cache holds `sha256`. Not hashed again: a copy is verified as it is written, comes into place only whole,
 * is read-only, and nothing but this cache writes here (the store, which hands out paths, checks on every hand-out).
 */
async function cachedFilePath(directory: string, sha256: string): Promise<string | null> {
  for (const path of await completeCopyPaths(directory, sha256)) if ((await stat(path)).isFile()) return path
  return null
}

function fileCacheBudget(directory: string, maxBytes: number, held: ReadonlyMap<string, number>) {
  /** One sha's copy: its size once (its names are links to the same bytes), and when it was last read. */
  const copyOf = async (name: string) => {
    const dir = join(directory, name)
    // A reader can release and stamp this copy before the listing returns. Sample both clocks afterwards.
    const entries = await readdir(dir).catch(() => [] as string[])
    const [folder, ...files] = await Promise.all([
      stat(dir).catch(() => null),
      ...entries.filter(file => !file.endsWith('.part')).map(file => stat(join(dir, file)).catch(() => null)),
    ])
    const file = files.find(info => info?.isFile())
    // Existing copies may still have their most recent access recorded only on the file.
    return file ? { size: file.size, readAt: Math.max(folder?.mtimeMs ?? 0, ...files.map(info => info?.atimeMs ?? 0)) } : null
  }
  const trim = async () => {
    await requireAgentFileTreeAccess(directory)
    const names = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return [] as string[]; throw error })
    const copies = await Promise.all(names.map(async name => ({
      name, copy: /^[0-9a-f]{32}$/.test(name) ? await copyOf(name) : null,
    })))
    copies.sort((a, b) => (b.copy?.readAt ?? 0) - (a.copy?.readAt ?? 0))
    // A copy someone holds counts like any other and is never dropped, even past the budget. What is not a complete
    // copy (an interrupted write, a file moved aside) is dropped, unless it is being written.
    const roleOf = (name: string, complete: boolean): BudgetRole =>
      complete ? held.has(name) ? 'held' : 'budget' : held.has(name) ? 'keep' : 'drop'
    return trimToBytes(copies, maxBytes,
      async ({ name, copy }) => ({ role: roleOf(name, !!copy), size: () => copy!.size }),
      ({ name }) => rm(join(directory, name), { recursive: true, force: true }))
  }
  return byteBudget(maxBytes, trim, error => storeLog.warn({ error }, 'file cache trim failed'))
}

export function createFileCache(directory: string, maxBytes = FILE_CACHE_BYTES) {
  const held = new Map<string, number>(), filling = new Map<string, Promise<unknown>>()
  // Held by the folder's name, which is what the budget lists.
  const hold = (sha256: string) => { held.set(shaFolder(sha256), (held.get(shaFolder(sha256)) ?? 0) + 1) }
  const release = (sha256: string) => {
    const left = held.get(shaFolder(sha256))! - 1
    if (left) held.set(shaFolder(sha256), left); else held.delete(shaFolder(sha256))
  }
  const budget = fileCacheBudget(directory, maxBytes, held)
  return { directory, idle: budget.idle,
    /**
     * A file already read and verified as `sha256` (a network read's own private file) made the cache's copy, linked where
     * the filesystem can: its bytes are not written again. Through `read`'s `fill`, as any copy comes in.
     */
    async place(sha256: string, name: string, path: string) {
      if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid stored file SHA-256')
      const target = await requireAgentFileAccess(storedFilePath(directory, sha256, name)), part = `${target}.${randomUUID()}.part`
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await link(await requireAgentFileAccess(path), part).catch(async error => { if (error.code !== 'EXDEV') throw error; await copyFile(path, part) })
      await rename(part, target)
    },
    /**
     * The cached copy of `sha256`, held until disposed, and where it is (`path`, for a clone; never handed out); `null`
     * when the cache has none. `fill`: write it first when it is missing (into `directory`, the way the store is written).
     */
    async read(sha256: string, fill?: () => Promise<unknown>): Promise<FileBytes & { path: string } | null> {
      hold(sha256)
      try {
        let path = await cachedFilePath(directory, sha256)
        // One read of a copy over the network at a time: whoever else wants it waits and takes what that read wrote.
        if (!path && fill && filling.has(sha256)) {
          await filling.get(sha256)!.catch(() => undefined)
          path = await cachedFilePath(directory, sha256)
        }
        if (!path && fill) {
          const mine = fill()
          filling.set(sha256, mine)
          try { await mine } finally { if (filling.get(sha256) === mine) filling.delete(sha256) }
          path = await cachedFilePath(directory, sha256)
          if (path) budget.wrote((await stat(path)).size)
        }
        if (!path) { release(sha256); return null }
        // Some filesystems coalesce atime-only updates within a second. Stamp the copy's own
        // directory on handout and release; changing the file's mtime would invalidate open blobs.
        const dir = dirname(path), used = () => {
          const now = new Date()
          return utimes(dir, now, now)
        }
        await used()
        const blob = await openAsBlob(path)
        let disposed = false
        return {
          path, size: blob.size,
          read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
          async dispose() {
            if (disposed) return
            disposed = true
            await used().catch(error => storeLog.warn({ error }, 'file cache copy not stamped'))
            release(sha256); budget.released()
          },
        }
      } catch (error) { release(sha256); throw error }
    },
  }
}

/**
 * A file this machine sent from its own disk is not copied: `<home>/file-origins/<sha256>` names where it is. Every hand-out
 * hashes it again. One that no longer holds its sha (changed, moved or deleted) is no copy: a reader then reads it from where
 * else it is kept, and an upload still owing those bytes fails, saying so (`FileOriginChangedError`).
 */
// External opens and uploads (including other processes) must never retire each other's records.
type Origin = 'file-origins' | 'file-opened-paths'
function originOf(home: string, sha: string, kind: Origin) {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('Invalid stored file SHA-256')
  return requireAgentFileAccess(homePath(home, kind, sha))
}
class FileOriginChangedError extends Error {
  readonly code = 'original_changed'
  constructor(readonly path: string) { super(`The original file changed or was removed before its upload finished: ${path}`) }
}
export async function recordFileOrigin(guguHome: string, sha256: string, path: string, kind: Origin = 'file-origins'): Promise<void> {
  const record = await originOf(guguHome, sha256, kind), part = `${record}.${randomUUID()}.part`
  await mkdir(dirname(record), { recursive: true, mode: 0o700 })
  try { await writeFile(part, JSON.stringify({ path }), { mode: 0o600 }); await rename(part, record) }
  catch (error) { await rm(part, { force: true }); throw error }
}
export async function forgetOpenedOrigin(home: string, sha: string, path: string) {
  const record = await originOf(home, sha, 'file-opened-paths')
  if (await readOrigin(record) === path) await rm(record, { force: true })
}
async function readOrigin(record: string): Promise<string | null> {
  const text = await readFile(record, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error })
  return text === null ? null : (JSON.parse(text) as { path: string }).path
}
/** Unchecked location. Old external copies shared the upload index, so a reopen still checks its receipt. */
export async function fileOriginPath(home: string, sha: string, first: Origin = 'file-origins') {
  return await readOrigin(await originOf(home, sha, first))
    ?? readOrigin(await originOf(home, sha, first === 'file-origins' ? 'file-opened-paths' : 'file-origins'))
}
/**
 * This machine's bytes of `sha256` and where they are: the store's copy, else the original it sent. `strict`: an original
 * that changed throws.
 */
export async function localCopy(guguHome: string, sha256: string, strict = false): Promise<{ path: string; blob: Blob } | null> {
  const stored = await storedCopy(guguHome, sha256)
  if (stored) return stored
  const path = await fileOriginPath(guguHome, sha256)
  if (path === null) return null
  // An original that cannot be opened any more (moved, deleted, no longer readable) holds no bytes here.
  // (openAsBlob throws a missing file at once, not through its promise.)
  const blob = await (async () => openAsBlob(await requireAgentFileAccess(path)))().catch(() => null)
  const hash = createHash('sha256')
  if (blob) for await (const chunk of blob.stream()) hash.update(chunk)
  if (blob && hash.digest('hex') === sha256) return { path, blob }
  if (strict) throw new FileOriginChangedError(path)
  return null
}

/**
 * The chat files this account read here, each as the server last named it: `<home>/file-revisions/<account>/<item>`.
 * Only names: the bytes are kept elsewhere (the store, the file cache), by sha256. Offline, a file opens as named here.
 */
const revisionsOf = (guguHome: string, accountId: string, itemId?: string) => {
  if (!/^[\w-]+$/.test(accountId) || itemId !== undefined && !/^[\w-]+$/.test(itemId)) throw new Error('Invalid file revision record')
  return homePath(guguHome, 'file-revisions', accountId, ...(itemId === undefined ? [] : [itemId]))
}
/** The latest read replaces what was recorded of the file before. */
export async function recordFileRevision(guguHome: string, accountId: string, revision: FileRevision): Promise<void> {
  if (!revision.item_id || !revision.chat_id || !revision.sha256) return
  const record = await requireAgentFileAccess(revisionsOf(guguHome, accountId, revision.item_id))
  const part = `${record}.${randomUUID()}.part`
  await mkdir(dirname(record), { recursive: true, mode: 0o700 })
  await writeFile(part, JSON.stringify(revision), { mode: 0o600 }); await rename(part, record)
}
/** `itemId` as this account last read it here, or null. */
export async function knownFileRevision(guguHome: string, accountId: string, itemId: string): Promise<FileRevision | null> {
  const record = await requireAgentFileAccess(revisionsOf(guguHome, accountId, itemId))
  const text = await readFile(record, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error })
  return text === null ? null : JSON.parse(text) as FileRevision
}
/** Forget `itemId`, or, without it, everything this account read here. */
export async function forgetFileRevisions(guguHome: string, accountId: string, itemId?: string): Promise<void> {
  await rm(await requireAgentFileTreeAccess(revisionsOf(guguHome, accountId, itemId)), { recursive: true, force: true })
}

/** Keep outgoing bytes through the same verified, atomic, read-only store used for downloaded originals. */
export async function storeBytes(guguHome: string, sha256: string, name: string, bytes: Blob): Promise<void> {
  if (await storedCopy(guguHome, sha256)) return
  await storeFileBytes(fileStoreDirectory(guguHome), sha256, name, bytes.type, { size: bytes.size, read: async (offset, length) => new Uint8Array(await bytes.slice(offset, offset + length).arrayBuffer()) })
}
/**
 * Bytes into the store or the file cache (`directory`), checked against the sha as they are written. `path`: where they are
 * on this machine's disk, cloned from there rather than written again (and checked again after).
 */
export async function storeFileBytes(directory: string, sha256: string, name: string, contentType: string, bytes: Pick<FileBytes, 'size' | 'read'> & { path?: string }): Promise<SavedFile> {
  const revision = { source: 'managed-object' as const, file_name: name, content_type: contentType || 'application/octet-stream', size_bytes: bytes.size, sha256 }
  const source = async () => ({ size: bytes.size, read: bytes.read, dispose: async () => {} })
  const here = async () => bytes.path ? { ...await source(), path: bytes.path } : null
  const save = createFileSaver({ local: async () => null, metadata: async () => ({ status: 'ready', revision }), managed: source, here, ssh: async () => null })
  // The saver consumes these local bytes; its ref is a placeholder, never a cloud read or authorization.
  return save(revision, { ref: { message_id: sha256 }, actor: { accountId: 'local', actorId: 'local' } }, directory, name, true)
}
