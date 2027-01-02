import type { RuntimeAuth } from '@gugu/core'
import type { Keeping } from '../shared/keeping'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileSha256, openedCopy, publishOpenedCopy, rememberSave } from './openedFile'
import { readCachedDeviceId } from '@gugu/core/cloud/deviceRuntime'
import { accountAttachmentsEndpoint, attachmentRequest, offerImagePreviewOf, previewOffered, settleDeviceUpload, withUploadedAttachment, type AttachmentsEndpoint } from '@gugu/core/cloud/attachmentsApi'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { createFileMetadataLoader } from '@gugu/core/cloud/fileMetadata'
import { cloudFileProviders } from '@gugu/core/cloud/fileProviders'
import { createFileCache, createFileChunkCache, createFileSink, createFileSaver, fileCacheDirectory, forgetFileRevisions, knownFileRevision, localCopy, recordFileRevision, storeFileBytes, writeFileAt, writeFileBytes, writeFileHandle, type PublishFile } from '@gugu/core/local/files/fileSnapshots'
import { createFileResolver, requireFileRevision, type FileActor, type FileBytes, type FileContext, type FileMetadata, type FilePreview, type FileProviders, type FileRef, type FileRevision, type ResolvedFile } from '@gugu/core/shared/fileResolver'
import type { ChatFileRef, FilesPlatform } from '@shared/extensions/app-files-core'
import { coreLogger } from '@gugu/core/log'
import { resolveGuguHome } from '@gugu/core/local/state/paths'
import { homePath } from '@gugu/core/local/state/localData'
import { deviceUploads } from '@gugu/core/shared/fileStorage'
import { readServerConnectVia } from '@gugu/core/cloud/serverConnectVia'
import { readUserSettingsConfig, type SettingsTableClient } from '@gugu/core/cloud/userSettings'
import { PROJECT_FILE_READ, createProjectFileReader, createProjectFileStreamer, heldFileBytes, heldFileRoot, localProjectFileProvider } from './projectFileHost'
import { ownSshFileProvider, type HeldFileSshLinks } from './projectFileSsh'
import { findProjectFileByName, heldRevisionBySha, type ProjectFileLookup } from './heldFileRecords'
import { createProjectFilePublisher } from './projectFilePublication'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { copySnapshot } from '@gugu/core/local/files/fileSnapshots'
import { sanitizeRemoteFileName } from './remoteFileOpen'
import { attachmentDownloadName, nameRoom } from '@gugu/core/shared/attachmentDownloadName.mjs'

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
  deps: { home: string; accountEnv(accountId: string): NodeJS.ProcessEnv },
  cache: ReturnType<typeof createFileCache>,
  identity: Parameters<typeof createProjectFileReader>[0]['identity'],
  store: Parameters<typeof createProjectFileReader>[0]['store'],
) {
  /** The bytes of a file this device holds, found by its sha: read where they are, checked against it. */
  const held = async (sha256: string): Promise<{ path: string; blob: Blob } | null> => {
    const { accountId, deviceId } = await identity()
    const revision = await heldRevisionBySha(sha256, accountId, deviceId, deps.accountEnv(accountId))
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
  const save = (copy: FileBytes & { path?: string }, target: string, sha256: string, publish?: PublishFile) => copy.path
    ? writeFileAt(target, 0o644, async partial => {
      await copySnapshot(copy.path!, partial)
      if (await fileSha256(partial) !== sha256) throw new Error('This machine\'s copy changed while it was saved')
    }, publish)
    : writeFileBytes(copy, target, 0o644, publish)
  /**
   * A file saved where the person says (`pick`: the save dialog, or where it opens in its system app, given the sha being
   * saved when it is known; `null` saves nothing). The bytes are this machine's.
   * `known`: its bytes of the file as the window already knows it (and their sha), saved without asking the server
   * (local-first, as an open is). Otherwise the server says what the file is now, written from this machine's copy of it
   * (`here`: a file it holds is read where it is), read into the file cache first when it has none. `revision`: the file
   * saved, for the window to know next time.
   */
  const download = async (
    _leave: Keeping,
    ref: FileRef, actor: FileActor, pick: (sha256?: string) => Promise<string | null>, known: { bytes: FileBytes & { path?: string }; sha256: string } | null, signal?: AbortSignal, publish?: PublishFile,
  ): Promise<{ saved: boolean; revision?: FileRevision } | { status: Exclude<FileMetadata['status'], 'ready'> }> => {
    const write = async (copy: FileBytes & { path?: string }, target: string, sha: string) => {
      await save(copy, target, sha, publish)
      if (!publish) await rememberSave(home, actor.accountId, sha, target)
    }
    if (known) {
      try { const target = await pick(known.sha256); if (target) await write(known.bytes, target, known.sha256); return { saved: !!target } }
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
        try { await write(copy, target, revision.sha256) } finally { await copy.dispose() }
      }
      return { saved: true, revision }
    } finally { await file.dispose() }
  }
  /**
   * Reopen the person's copy, including their edits. For another revision stage the bytes first: both the
   * destination and its provenance can change during a download. Only an explicit save dialog can clobber a name.
   */
  const openWith = async (leave: Keeping, ref: FileRef, actor: FileActor, name: string, known: { bytes: FileBytes & { path?: string }; sha256: string } | null, folder?: string, signal?: AbortSignal, handoff?: (path: string) => Promise<void>, expectedSha?: string) => {
    const directory = folder ? join(downloadsRoot, attachmentDownloadName(sanitizeRemoteFileName(folder))) : downloadsRoot
    // A second copy of the same name is numbered (openedFile.ts `names`).
    const path = join(directory, attachmentDownloadName(sanitizeRemoteFileName(name), nameRoom(directory) - ' (1000)'.length))
    let opened = { path, saved: false }, revision = ''
    const saved = await download(leave, ref, actor, async sha => {
      if (!sha) throw new Error('A file opened in its app needs its sha256')
      if (expectedSha && expectedSha !== sha) throw new Error('The file changed before it could be opened')
      revision = sha
      const previous = await openedCopy(home, downloadsRoot, sha, handoff)
      if (!previous) return path
      opened.path = previous
      return null
    }, known, signal, async partial => {
      opened = await publishOpenedCopy(home, downloadsRoot, path, revision, partial, handoff)
    })
    return 'status' in saved ? saved : { ...saved, ...opened }
  }
  return { download, openWith }
}

type DesktopFileAccessDependencies = {
  auth(): Promise<RuntimeAuth | null>
  accountProcessDevice?: (owner: string) => Promise<string | null>
  links(): HeldFileSshLinks | null; tempRoot: string; fetch: typeof globalThis.fetch; env?: NodeJS.ProcessEnv
  /** Where a chat file opened in its system app is kept as the person's own copy: `<Downloads>/咕咕`. */
  downloads: string
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>
  /**
   * The Gugu home an account's own process works in: under it are the copies this device keeps of what the account sends
   * (a held file whose `host_root` is null) and their records (`@@@kept-files-account-home`).
   */
  accountEnv(accountId: string): NodeJS.ProcessEnv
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
export type ConfirmedUpload = { accountId: string; deviceId: string; endpoint: AttachmentsEndpoint }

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
 * function settles them on the file (`file-upload-settle`), from then on a file like any uploaded one (a live document
 * when it is text within the live-text limit). The server
 * checks that this device keeps the file and these are its bytes. One upload per file at a time.
 */
function createHeldFileUploader(deps: {
  identity(): Promise<{ accountId: string; deviceId: string }>; store(accountId: string): Promise<string>; endpoint(): Promise<AttachmentsEndpoint>
}) {
  const running = new Map<string, Promise<void>>()
  const upload = async (request: HeldFileUploadRequest, confirmed?: ConfirmedUpload) => {
    const { accountId, deviceId } = await deps.identity()
    if (confirmed && (accountId !== confirmed.accountId || deviceId !== confirmed.deviceId)) throw new Error('Account changed')
    const name = request.relative_path.split('/').at(-1)!
    // The bytes go up typed by their name, as every upload is (`@@@upload-type`): the server keeps that type as the
    // stored blob's, and a reader streams a video only from a video/* blob. The revision only reads them here.
    const revision: FileRevision = { source: 'local', item_id: request.item_id, chat_id: request.chat_id, file_name: name, content_type: 'application/octet-stream',
      size_bytes: request.size_bytes, sha256: request.sha256, host_account_id: accountId, host_device_id: deviceId,
      host_project_id: request.host_project_id, host_root: request.host_root, relative_path: request.relative_path }
    requireFileRevision(revision)
    const { blob: bytes } = await heldFileBytes(revision, await heldFileRoot(revision, deps.store))
    const endpoint = confirmed?.endpoint ?? await deps.endpoint()
    await withUploadedAttachment(endpoint, { bytes, name, contentType: '', sha256: request.sha256 },
      { chat_id: request.chat_id, as: accountId },
      staging_key => settleDeviceUpload(endpoint, { item_id: request.item_id, staging_key }))
  }
  return async (value: unknown, confirmed?: ConfirmedUpload): Promise<void> => {
    const request = heldFileUploadRequest(value)
    const key = `${confirmed?.accountId ?? ''}:${request.item_id}:${request.sha256}`
    let run = running.get(key)
    if (!run) {
      run = upload(request, confirmed).finally(() => running.delete(key))
      running.set(key, run)
    }
    return run
  }
}

export function createDesktopFileAccess(deps: DesktopFileAccessDependencies) {
  const store = async (accountId: string) => {
    const directory = homePath(resolveGuguHome(deps.accountEnv(accountId)), 'project-files')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    return directory
  }
  // The account process owns the device row. Its window has no device cache of its own, even if an old file remains.
  const deviceFor = async (owner: string) => {
    if (!deps.accountProcessDevice) return readCachedDeviceId(deps.env, owner)
    const id = await deps.accountProcessDevice(owner)
    if (!id) throw new Error('Account device unavailable')
    return id
  }
  const identity = async () => {
    const auth = await deps.auth(); if (!auth) throw new Error('File reader is not signed in')
    return { accountId: auth.userId, deviceId: await deviceFor(auth.userId) }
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
  const read = createProjectFileReader({ identity, store, accountEnv: deps.accountEnv, later })
  /** The same held files as `read`, as one stream on a device link (`file.stream`). */
  const stream = createProjectFileStreamer({ identity, store, accountEnv: deps.accountEnv, later })
  const metadata = createFileMetadataLoader(async (context, refs) => attachmentRequest(await endpoint(context), 'file-resolve', { refs, as: context.actor.actorId }, context.signal,
  () => context.progress?.(0, 0, true)))
  const cache = createFileCache(fileCacheDirectory(deps.home)), log = coreLogger('file-cache')
  // A read for display goes into its own private file, shown before the server acknowledges it (`keepAcknowledged`).
  const sink = async (size: number) => {
    const staged = await createFileSink(deps.tempRoot, size)
    return { ...staged, commit: async (): Promise<FileBytes> => ({ ...await staged.commit(), path: staged.path() }) }
  }
  const cloud = cloudFileProviders({ endpoint, metadata, cache: createFileChunkCache(deps.tempRoot), sink })
  const local = localProjectFileProvider({ identity, read, store, accountEnv: deps.accountEnv })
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
      const local = await findProjectFileByName(ref.chat, ref.name, accountId, deviceId, deps.accountEnv(accountId))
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
  const publish = createProjectFilePublisher({ identity, store, rpc: deps.rpc, accountEnv: deps.accountEnv,
    preview: async (original, contentType, sha256) => {
      offerImagePreviewOf(await endpoint(), original, contentType, sha256, (await identity()).accountId)
      await previewOffered(sha256)
    },
    // Read at each send, never cached: a change in Settings applies to the next file. A server knows how it is reached
    // (connect-via.json in its account directory); a desktop has none and uploads by default.
    async uploads(chatId, actor) {
      const auth = await deps.auth(); if (!auth) throw new Error('File publisher is not signed in')
      const [config, deviceId] = await Promise.all([readUserSettingsConfig(deps.settings(auth.accessToken), auth.userId, 'user'), deviceFor(auth.userId)])
      if (deviceUploads(config, deviceId, readServerConnectVia((deps.env ?? process.env).GUGU_TASK_HOST_USER_DATA)?.via)) return true
      if (!chatId || !await capabilityOffered('managed_host')) return false
      const required = await deps.rpc('file_storage_required', { p_chat: chatId, p_as: actor ?? auth.userId })
      if (typeof required !== 'boolean' || (await deps.auth())?.userId !== auth.userId) throw new Error('File storage policy unavailable')
      return required
    },
  })
  return { providers, resolve, resolveAccount, uploadKept, knownFile, recordSent, forgetFile, forgetAccount, read, stream, uploadHeld, publish, held, here, cloud: windowReads, download, openWith,
    handlers: (transport: 'ssh' | 'realtime'): DeviceRpcHandlers => transport === 'ssh' ? sshHandlers : {},
  }
}
