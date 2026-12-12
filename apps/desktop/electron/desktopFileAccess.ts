import type { RuntimeAuth } from '@gugu/core'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { lstat, mkdir, stat } from 'node:fs/promises'
import { platform } from 'node:os'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { extname, isAbsolute, join, relative } from 'node:path'
import { readCachedDeviceId } from '@gugu/core/cloud/deviceRuntime'
import { accountAttachmentsEndpoint, attachmentRequest, offerImagePreviewOf, settleDeviceUpload, withUploadedAttachment, type AttachmentsEndpoint } from '@gugu/core/cloud/attachmentsApi'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { createFileMetadataLoader } from '@gugu/core/cloud/fileMetadata'
import { cloudFileProviders } from '@gugu/core/cloud/fileProviders'
import { createFileCache, createFileChunkCache, createFileSink, createFileSaver, fileCacheDirectory, fileOriginPath, forgetFileOrigin, forgetFileRevisions, knownFileRevision, localCopy, recordFileOrigin, recordFileRevision, storeFileBytes, writeFileAt, writeFileBytes, writeFileHandle, type AlternateAfterRenameFailure } from '@gugu/core/local/files/fileSnapshots'
import { createFileResolver, requireFileRevision, type FileActor, type FileBytes, type FileContext, type FileMetadata, type FilePreview, type FileProviders, type FileRef, type FileRevision, type ResolvedFile } from '@gugu/core/shared/fileResolver'
import type { ChatFileRef, FilesPlatform } from '@shared/extensions/app-files-core'
import { coreLogger } from '@gugu/core/log'
import { deviceUploads } from '@gugu/core/shared/fileStorage'
import { readServerConnectVia } from '@gugu/core/cloud/serverConnectVia'
import { readUserSettingsConfig, type SettingsTableClient } from '@gugu/core/cloud/userSettings'
import { PROJECT_FILE_READ, createProjectFileReader, createProjectFileStreamer, heldFileBytes, heldFileRoot, localProjectFileProvider } from './projectFileHost'
import { ownSshFileProvider, type HeldFileSshLinks } from './projectFileSsh'
import { findProjectFileByName, heldRevisionBySha, type ProjectFileLookup } from './heldFileRecords'
import { createProjectFilePublisher } from './projectFilePublication'
import { copySnapshot } from '@gugu/core/local/files/fileSnapshots'
import { sanitizeRemoteFileName } from './remoteFileOpen'

/** One composition root for native IPC, Apps, MCP and inbox. Identity lookup here never registers or refreshes. */
type RpcReply = { data: unknown; error: { message: string; code: string; details: string; hint: string } | null }
/** The account file resolver the session side's setAccountFileResolver takes (installed by sessionpage-platform-ipc.ts). */
type AccountFileResolver = (ref: FileRef | ChatFileRef, actor?: string | null, options?: Parameters<NonNullable<FilesPlatform['resolveFile']>>[2]) => Promise<ResolvedFile | null>

/**
 * The database RPC the desktop file paths call, as the signed-in reader. A refusal becomes an Error carrying the
 * database message and its structured diagnostics (code / details / hint), with the original as its cause, so the
 * App sees the real reason a file was not changed; a network rejection passes through as it is.
 */
export function signedInFileRpc(
  auth: () => Promise<{ accessToken: string } | null>,
  client: (accessToken: string) => { rpc(name: string, args: Record<string, unknown>): PromiseLike<RpcReply> },
): (name: string, args: Record<string, unknown>) => Promise<unknown> {
  return async (name, args) => {
    const session = await auth()
    if (!session) throw new Error('File reader is not signed in')
    const { data, error } = await client(session.accessToken).rpc(name, args)
    if (error) throw Object.assign(new Error(error.message, { cause: error }), { code: error.code, details: error.details, hint: error.hint })
    return data
  }
}

function createFileCopyRecorder(
  home: string,
  cache: ReturnType<typeof createFileCache>,
  log: ReturnType<typeof coreLogger>,
) {
  /**
   * @@@one-record - A file is recorded for opening offline (`knownFile`) where the server stood behind the person's own
   * read of it (not an agent's, which reads as itself): a network read once acknowledged, a file this account sent. The
   * latest such read replaces the record.
   */
  const record = async (revision: FileRevision, actor: FileActor) => {
    if (actor.actorId === actor.accountId) await recordFileRevision(home, actor.accountId, revision)
  }
  /**
   * A network read is shown first; once the server acknowledges it, its bytes go into the file cache (its own file linked
   * in, not written again) and the file is recorded. No reader waits for that, and failing only loses the copy; letting
   * the read go waits for it, so nothing is left half done.
   */
  const keepAcknowledged = (revision: FileRevision, context: FileContext, file: FileBytes): FileBytes => {
    const { sha256, file_name: name, content_type: type } = revision
    if (!sha256) return file
    const keep = async () => {
      const copy = await cache.read(sha256, () => file.path ? cache.place(sha256, name, file.path) : storeFileBytes(cache.directory, sha256, name, type, file))
      await copy?.dispose()
      await record(revision, context.actor)
    }
    const kept = (file.acknowledged ?? Promise.resolve()).then(() => keep().catch((error: unknown) => log.warn({ error }, 'read copy not kept')), () => undefined)
    return { ...file, dispose: () => kept.then(() => file.dispose()) }
  }
  return { record, keepAcknowledged }
}

function createLocalFileCopies(
  deps: { home: string; env?: NodeJS.ProcessEnv },
  cache: ReturnType<typeof createFileCache>,
  identity: Parameters<typeof createProjectFileReader>[0]['identity'],
  store: Parameters<typeof createProjectFileReader>[0]['store'],
) {
  /** The bytes of a file this device holds, found by its sha: read where they are, checked against it. */
  const held = async (sha256: string): Promise<{ path: string; blob: Blob } | null> => {
    const { accountId, deviceId } = await identity()
    const revision = await heldRevisionBySha(sha256, accountId, deviceId, deps.env)
    // Not readable here now (no root known, the file moved or changed): this machine has no bytes of it.
    return revision ? heldFileRoot(revision, store).then(root => heldFileBytes(revision, root)).catch(() => null) : null
  }
  const blobBytes = ({ path, blob }: { path: string; blob: Blob }): FileBytes & { path: string } => ({
    path, size: blob.size, dispose: async () => {},
    read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
  })
  /**
   * This machine's bytes of `sha256`, without the network: the file store's copy or an original this machine sent, a
   * file it holds in a project, else what the window read before (the file cache).
   */
  const here = async (sha256: string): Promise<FileBytes & { path?: string } | null> => {
    const kept = await localCopy(deps.home, sha256) ?? await held(sha256)
    return kept ? blobBytes(kept) : cache.read(sha256)
  }
  /** `itemId` as this account last read or sent it here, when this machine has its bytes; no network. */
  const knownFile = async (itemId: string): Promise<FileRevision | null> => {
    const revision = await knownFileRevision(deps.home, (await identity()).accountId, itemId)
    // Bytes not here now (the cache let them go, a drive not mounted) leave the record: they may be here again.
    const bytes = revision ? await here(revision.sha256!) : null
    if (!bytes) return null
    await bytes.dispose(); return revision
  }
  return { held, here, knownFile }
}

function createDesktopFileDownload(
  home: string,
  downloadsRoot: string,
  cache: ReturnType<typeof createFileCache>,
  here: ReturnType<typeof createLocalFileCopies>['here'],
  resolve: ReturnType<typeof createFileResolver>,
  saveTo: ReturnType<typeof createFileSaver>,
) {
  /**
   * This machine's copy of `sha256` saved as the person's own file: a copy with a path is cloned where the filesystem can,
   * anything else written as bytes. The clone is hashed again, as the store's is: a file this machine holds (an original
   * it sent) may change between the lookup and the clone, and changed bytes are not that revision.
   */
  const save = (copy: FileBytes & { path?: string }, target: string, sha256: string, alternate?: AlternateAfterRenameFailure) => copy.path
    ? writeFileAt(target, 0o644, async partial => {
      await copySnapshot(copy.path!, partial)
      if (await fileSha256(partial) !== sha256) throw new Error('This machine\'s copy changed while it was saved')
    }, alternate)
    : writeFileBytes(copy, target, 0o644, alternate)
  /**
   * A file saved where the person says (`pick`: the save dialog, or where it opens in its system app, given the sha being
   * saved when it is known; `null` saves nothing). The bytes are this machine's.
   * `known`: its bytes of the file as the window already knows it (and their sha), saved without asking the server
   * (local-first, as an open is). Otherwise the server says what the file is now, written from this machine's copy of it
   * (`here`: a file it holds is read where it is), read into the file cache first when it has none. `revision`: the file
   * saved, for the window to know next time.
   */
  const download = async (
    ref: FileRef, actor: FileActor, pick: (sha256?: string) => Promise<string | null>, known: { bytes: FileBytes & { path?: string }; sha256: string } | null, signal?: AbortSignal, alternate?: AlternateAfterRenameFailure,
  ): Promise<{ saved: boolean; revision?: FileRevision } | { status: Exclude<FileMetadata['status'], 'ready'> }> => {
    if (known) {
      try { const target = await pick(known.sha256); if (target) await save(known.bytes, target, known.sha256, alternate); return { saved: !!target } }
      finally { await known.bytes.dispose() }
    }
    const file = await resolve(ref, actor, signal ? { signal } : {})
    if (file.status !== 'ready') return { status: file.status }
    try {
      const target = await pick(file.revision.sha256)
      if (!target) return { saved: false }
      const context: FileContext = { ref, actor, ...(signal ? { signal } : {}) }, { revision } = file
      if (!revision.sha256) await writeFileHandle(file, target, 0o644)
      else {
        const copy = await here(revision.sha256)
          ?? (await cache.read(revision.sha256, () => saveTo(revision, context, cache.directory, revision.file_name, true)))!
        try { await save(copy, target, revision.sha256, alternate) } finally { await copy.dispose() }
      }
      return { saved: true, revision }
    } finally { await file.dispose() }
  }
  /**
   * A chat file opened in its system app is the person's own copy, a normal writable file in
   * `<Downloads>/咕咕/<group>/`. The copy written for a revision is recorded as that revision's origin (`file-origins`):
   * opening the revision again opens that file as it is, edited or not, and this machine reads the revision there while
   * it still holds its bytes. A copy nobody edited (it still holds the revision it was written for) follows the revision
   * opened: a newer one replaces it there. A name that holds other bytes (an edited copy, a file of the person's own) is
   * never written over, and an unedited copy still in use can't be replaced: the revision goes to the next free 「name (n).ext」. A file this machine sent is opened the same
   * way, as a copy: its original stays the person's, untouched.
   */
  const openWith = async (ref: FileRef, actor: FileActor, name: string, known: { bytes: FileBytes & { path?: string }; sha256: string } | null, folder?: string, signal?: AbortSignal) => {
    const directory = folder ? join(downloadsRoot, sanitizeRemoteFileName(folder)) : downloadsRoot
    const filename = sanitizeRemoteFileName(name)
    let target: string | null = null, opened: string | null = null, replaced: string | null = null
    let next = 1
    const saved = await download(ref, actor, async sha => {
      if (!sha) throw new Error('A file opened in its app needs its sha256')
      opened = sha
      target = await openedCopy(sha)
      if (target) return null
      const free = await freeName(directory, filename, sha)
      target = free.path
      if (free.held === sha) return null
      replaced = free.held
      next = free.n + 1
      return target
    }, known, signal, async error => {
      const code = (error as NodeJS.ErrnoException | null)?.code
      const busy = code === 'EBUSY' || (code === 'EPERM' || code === 'EACCES') && platform() === 'win32'
      if (!target || !replaced || !busy) return null
      const dest = await lstat(target)
      // Windows also uses EPERM/EACCES for permission errors. Never treat a missing or read-only object as a busy copy.
      if (!dest.isFile() || !(dest.mode & 0o200)) return null
      const free = await freeName(directory, filename, null, next)
      target = free.path
      replaced = null
      return target
    })
    if ('status' in saved) return saved
    await recordFileOrigin(home, opened!, target!)
    // The revision it held is no longer there: opening that one writes it again.
    if (saved.saved && replaced) await forgetFileOrigin(home, replaced, target!)
    return { ...saved, path: target! }
  }
  /** The copy opened before for `sha256`, where it still is: the person may have changed it since, and it opens as it is. */
  const openedCopy = async (sha256: string) => {
    const path = await fileOriginPath(home, sha256)
    if (!path || relative(downloadsRoot, path).startsWith('..') || isAbsolute(relative(downloadsRoot, path))) return null
    return await exists(path) ? path : null
  }
  /**
   * `name` in `directory`, else 「name (2).ext」, 「name (3).ext」…: the first that is free, holds `sha256`, or is an unedited
   * copy (it holds the revision an open wrote there, so `file-origins` names it for its bytes). After a replacement fails,
   * start after that name and only consider empty names. `held`: what is there now.
   */
  const freeName = async (directory: string, name: string, sha256: string | null, start = 1) => {
    const extension = extname(name), stem = name.slice(0, name.length - extension.length)
    for (let n = start; n <= 1000; n++) {
      const path = join(directory, n === 1 ? name : `${stem} (${n})${extension}`)
      if (sha256 === null) {
        const present = await lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
        if (!present) return { path, held: null, n }
      } else {
        const held = await heldAt(path)
        if (held === null || held === sha256 || await fileOriginPath(home, held) === path) return { path, held, n }
      }
    }
    throw new Error(`No free name for ${name} in ${directory}`)
  }
  return { download, openWith }
}

const exists = (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error })
/** The sha256 of the file at `path`, or null when there is none. */
const heldAt = async (path: string) => await exists(path) ? await fileSha256(path) : null
async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  return hash.digest('hex')
}

type DesktopFileAccessDependencies = {
  auth(): Promise<RuntimeAuth | null>
  links(): HeldFileSshLinks | null; tempRoot: string; fetch: typeof globalThis.fetch; env?: NodeJS.ProcessEnv
  /** Where a chat file opened in its system app is kept as the person's own copy: `<Downloads>/咕咕`. */
  downloads: string
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>
  /** Where this device keeps the copies of what it sends (a held file whose `host_root` is null). */
  deviceStore: string
  /** This device's Gugu home: its file cache (`fileCacheDirectory`) keeps what the window read over the network. */
  home: string
  /** The account's own settings rows, as the signed-in account: where this device's file storage choice is. */
  settings(accessToken: string): SettingsTableClient
}

function createCachedSshFileReader(
  ssh: FileProviders['ssh'],
  cache: ReturnType<typeof createFileCache>,
  record: ReturnType<typeof createFileCopyRecorder>['record'],
  log: ReturnType<typeof coreLogger>,
) {
  /** A file read straight into this machine's file cache, verified as it is written: the cache's copy is the read. */
  const intoCache = async (revision: FileRevision, fill: () => Promise<unknown>) => (await cache.read(revision.sha256!, fill))!
  // A held file read over this account's own SSH link goes straight into the file cache, and is recorded as a read
  // from this account's own device; a download streams the line.
  return async (revision: FileRevision, context: FileContext) => {
    const source = await ssh(revision, context)
    if (!source || context.download) return source
    const { sha256, file_name: name, content_type: type } = revision
    try {
      const copy = await intoCache(revision, () => storeFileBytes(cache.directory, sha256!, name, type, source))
      await record(revision, context.reader ?? context.actor).catch((error: unknown) => log.warn({ error }, 'file not recorded'))
      return copy
    } finally { await source.dispose() }
  }
}

/**
 * A reader's ask for a file this device keeps, as the server sends it on this device's own channel (`files.upload`):
 * which file, its bytes, and where this device keeps it (its project's root, or the device store).
 */
type HeldFileUploadRequest = { item_id: string; chat_id: string; sha256: string; size_bytes: number; host_project_id: string; host_root: string | null; relative_path: string }

function heldFileUploadRequest(value: unknown): HeldFileUploadRequest {
  const request = (value ?? {}) as Partial<HeldFileUploadRequest>
  const text = (field: unknown) => typeof field === 'string' && field.length > 0
  if (!text(request.item_id) || !text(request.chat_id) || !text(request.host_project_id) || !text(request.relative_path)
    || typeof request.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(request.sha256) || !Number.isSafeInteger(request.size_bytes)
    || !(request.host_root === null || text(request.host_root))) throw new Error('Invalid held file upload request')
  return request as HeldFileUploadRequest
}

/**
 * Someone who cannot read a file where this device keeps it asked for it (`chat.file_upload_request`): its bytes, read
 * where the ask says they are and checked against its sha and size, go up with the ordinary uploader, and the attachments
 * function settles them on the file (`file-upload-settle`), a stored file read like any other from then on. The server
 * checks that this device keeps the file and these are its bytes. One upload per file at a time.
 */
function createHeldFileUploader(deps: {
  identity(): Promise<{ accountId: string; deviceId: string }>; store(): Promise<string>; endpoint(): Promise<AttachmentsEndpoint>
}) {
  const running = new Map<string, Promise<void>>()
  const upload = async (request: HeldFileUploadRequest) => {
    const { accountId, deviceId } = await deps.identity()
    const name = request.relative_path.split('/').at(-1)!
    // The bytes alone go up: the file keeps its own name and type, and the server settles the upload with no declared type.
    const revision: FileRevision = { source: 'local', item_id: request.item_id, chat_id: request.chat_id, file_name: name, content_type: 'application/octet-stream',
      size_bytes: request.size_bytes, sha256: request.sha256, host_account_id: accountId, host_device_id: deviceId,
      host_project_id: request.host_project_id, host_root: request.host_root, relative_path: request.relative_path }
    requireFileRevision(revision)
    const { blob: bytes } = await heldFileBytes(revision, await heldFileRoot(revision, deps.store))
    const endpoint = await deps.endpoint()
    await withUploadedAttachment(endpoint, { bytes, name, contentType: revision.content_type, sha256: request.sha256 },
      { chat_id: request.chat_id, as: accountId },
      staging_key => settleDeviceUpload(endpoint, { item_id: request.item_id, staging_key }))
  }
  return async (value: unknown): Promise<void> => {
    const request = heldFileUploadRequest(value)
    const key = `${request.item_id}:${request.sha256}`
    let run = running.get(key)
    if (!run) {
      run = upload(request).finally(() => running.delete(key))
      running.set(key, run)
    }
    return run
  }
}

export function createDesktopFileAccess(deps: DesktopFileAccessDependencies) {
  const store = async () => { await mkdir(deps.deviceStore, { recursive: true, mode: 0o700 }); return deps.deviceStore }
  const identity = async () => {
    const auth = await deps.auth(); if (!auth) throw new Error('File reader is not signed in')
    return { accountId: auth.userId, deviceId: await readCachedDeviceId(deps.env, auth.userId) }
  }
  const endpoint = async (context?: FileContext) => {
    const auth = await deps.auth()
    if (!auth || context && auth.userId !== context.actor.accountId) throw new Error('File reader account changed')
    return accountAttachmentsEndpoint({ supabaseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(), getAccessToken: async () => auth.accessToken }, deps.fetch)
  }
  const later: ProjectFileLookup = async ref => {
    const row = await attachmentRequest(await endpoint(), 'file-resolve', { ref, as: (await identity()).accountId }) as FileRevision & { status?: string }
    return row?.status === 'ready' ? row : null
  }
  const read = createProjectFileReader({ identity, store, env: deps.env, later })
  /** The same held files as `read`, as one stream on a device link (`file.stream`). */
  const stream = createProjectFileStreamer({ identity, store, env: deps.env, later })
  const metadata = createFileMetadataLoader(async (context, refs) => attachmentRequest(await endpoint(context), 'file-resolve', { refs, as: context.actor.actorId }, context.signal))
  const cache = createFileCache(fileCacheDirectory(deps.home)), log = coreLogger('file-cache')
  // A read for display goes into its own private file, shown before the server acknowledges it (`keepAcknowledged`).
  const sink = async (size: number) => {
    const staged = await createFileSink(deps.tempRoot, size)
    return { ...staged, commit: async (): Promise<FileBytes> => ({ ...await staged.commit(), path: staged.path() }) }
  }
  const cloud = cloudFileProviders({ endpoint, metadata, cache: createFileChunkCache(deps.tempRoot), sink })
  const local = localProjectFileProvider({ identity, read, store, env: deps.env })
  const ssh = async (revision: FileRevision, context: FileContext) => { const links = deps.links(); return links ? ownSshFileProvider(links)(revision, context) : null }
  const { record, keepAcknowledged } = createFileCopyRecorder(deps.home, cache, log)
  const { held, here, knownFile } = createLocalFileCopies(deps, cache, identity, store)
  // Saving clones this machine's own copy when it has one (`here`), else reads into its own file.
  const saveTo = createFileSaver({ ...cloud, local, ssh, here: sha256 => here(sha256) })
  const providers: FileProviders = { ...cloud, local,
    managed: async (revision, context) => keepAcknowledged(revision, context, await cloud.managed(revision, context)),
    here: sha256 => here(sha256),
    ssh: createCachedSshFileReader(ssh, cache, record, log),
  }
  const resolve = createFileResolver({ ...providers, saveTo })
  /**
   * The window's cloud reads (`nativeFileHost` op `cloud`…): this machine's copy when it has one, else read and kept. A
   * preview is a video's signed address, which Chromium's media loader reads itself, or an image's small copy as bytes; an
   * image without one is shown from the file, read like any file.
   */
  const windowReads = {
    async read(revision: FileRevision, context: FileContext) {
      return (revision.sha256 ? await here(revision.sha256) : null) ?? await providers.managed(revision, context)
    },
    async preview(revision: FileRevision, context: FileContext) {
      const shown = await providers.preview!(revision, context, async () => { throw new Error('File preview is the file itself') })
      return shown instanceof Blob ? new Uint8Array(await shown.arrayBuffer()) : shown
    },
    expiredPreview: async (preview: FilePreview, context: FileContext) => new Uint8Array(await (await providers.expiredPreview!(preview, context)).arrayBuffer()),
  }
  const { download, openWith } = createDesktopFileDownload(deps.home, deps.downloads, cache, here, resolve, saveTo)
  const uploadHeld = createHeldFileUploader({ identity, store, endpoint })
  const resolveAccount: AccountFileResolver = async (ref, actor, options) => {
    const { accountId, deviceId } = await identity()
    if ('name' in ref) {
      const local = await findProjectFileByName(ref.chat, ref.name, accountId, deviceId, deps.env)
      if (!local) { if (options?.localOnly) return null; throw new Error('File must first be resolved to its item id') }
      ref = { item_id: local.item_id! }
    }
    const fileRef: FileRef = 'id' in ref ? { item_id: ref.id } : ref
    const reader = { accountId, actorId: actor ?? accountId }
    return resolve(fileRef, reader, { ...(options?.localOnly ? { localOnly: true } : {}), ...(options?.signal ? { signal: options.signal } : {}) })
  }
  /** A file kept on a device, to be copied (FilesPlatform `uploadKept`): its device uploads it, as for this account's reader. */
  const uploadKept = async (itemId: string, actorId: string) => resolve.uploadKept({ item_id: itemId }, { accountId: (await identity()).accountId, actorId })
  /** A file this account sent (`sent`): it opens offline from the bytes this machine sent it from. */
  const recordSent = async (revision: FileRevision, actor: FileActor) => { requireFileRevision(revision); await record(revision, actor) }
  /**
   * The server refused this account `itemId`, or the file moved on: what it read of it no longer opens offline. The bytes
   * stay where they are, a copy perhaps of other files too, until the cache lets them go.
   */
  const forgetFile = async (itemId: string) => forgetFileRevisions(deps.home, (await identity()).accountId, itemId)
  /** Signed out: nothing this account read here opens offline any more. */
  const forgetAccount = (accountId: string) => forgetFileRevisions(deps.home, accountId)
  const sshHandlers: DeviceRpcHandlers = { [PROJECT_FILE_READ]: async (payload, ctx) => ({ result: await read(payload as Parameters<typeof read>[0], ctx.request.user_id) }) }
  const publish = createProjectFilePublisher({ identity, store, rpc: deps.rpc, env: deps.env,
    preview: async (original, contentType, sha256) => offerImagePreviewOf(await endpoint(), original, contentType, sha256, (await identity()).accountId),
    // Read at each send, never cached: a change in Settings applies to the next file. A server knows how it is reached
    // (connect-via.json in its account directory); a desktop has none and uploads by default.
    async uploads() {
      const auth = await deps.auth(); if (!auth) throw new Error('File publisher is not signed in')
      const [config, deviceId] = await Promise.all([readUserSettingsConfig(deps.settings(auth.accessToken), auth.userId, 'user'), readCachedDeviceId(deps.env, auth.userId)])
      return deviceUploads(config, deviceId, readServerConnectVia((deps.env ?? process.env).GUGU_TASK_HOST_USER_DATA)?.via)
    },
  })
  return { providers, resolve, resolveAccount, uploadKept, knownFile, recordSent, forgetFile, forgetAccount, read, stream, uploadHeld, publish, held, here, cloud: windowReads, download, openWith,
    handlers: (transport: 'ssh' | 'realtime'): DeviceRpcHandlers => transport === 'ssh' ? sshHandlers : {},
  }
}
