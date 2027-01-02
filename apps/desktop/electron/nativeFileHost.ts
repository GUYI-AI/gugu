import type { ChatFileActions, FilePick } from '../shared/chat-file-actions'
import { randomUUID } from 'node:crypto'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { transferRefusalCode } from '@gugu/core/cloud/transferBudget'
import type { FolderUploadRequest, FolderUploadProgress, AttachmentDeclareRequest, createAttachmentUploadHost } from './attachmentUploadHost'
import type { SelectedProjectFile, ProjectFileMessage } from './projectFilePublication'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { fileReadFailure, fileRefKey, requireFileRange, requireFileRevision, type FileBytes, type FileContext, type FilePreview, type FileProviders, type FileRevision } from '@gugu/core/shared/fileResolver'

type NativeFileHostDependencies = {
  fileActions?: ChatFileActions
  attachments?: ReturnType<typeof createAttachmentUploadHost>
  owner(): Promise<string | null>
  alive(scope: number): boolean
  local: FileProviders['local']
  ssh: FileProviders['ssh']
  publish?(chatId: string, file: SelectedProjectFile, owner: string, message?: ProjectFileMessage): Promise<unknown>
  /** Several files published with their messages as one send (gugu#4903); null when this device uploads what it sends. */
  publishSend?(chatId: string, files: readonly { file: SelectedProjectFile; message: ProjectFileMessage }[], owner: string): Promise<unknown>
  /** This device keeps what it sends (its own file storage setting, read now): the composer plans a send by it. */
  publication?(chatId: string, actor: string): Promise<boolean>
  /** This machine's bytes of a sha (`desktopFileAccess.here`), held until disposed: asked only for a read already authorized. */
  stored?(sha256: string): Promise<FileBytes & { path?: string } | null>
  /** The files this account read or sent here (`desktopFileAccess`): as it opens offline, one it sent, one refused. */
  records?: {
    known(itemId: string): Promise<FileRevision | null>
    sent(revision: FileRevision, actor: FileContext['actor']): Promise<void>
    refused(itemId: string): Promise<void>
  }
  /**
   * This machine's bytes reach the renderer at an address (`createBytesPreview`, `gugu-preview://<id>/<sha>`), never over
   * this IPC: a `<video>` reads its ranges, a Blob is fetched whole. `release` takes the address down.
   */
  serve(sha256: string, contentType: string, file: Pick<FileBytes, 'size' | 'read'>): Promise<{ url: string; release(): void }>
  /**
   * The window's reads and saves of cloud files, all run here (`desktopFileAccess`): main signs, reads, verifies and keeps
   * the bytes, and the window reads the kept copy at its address. `preview`: a video's signed address, or a small preview's
   * bytes. `download`: saved where the person says, in the save dialog of the scope's window; `openWith`: opened in its
   * system app, as the person's own copy in `<Downloads>/咕咕/<folder>/`; `known`: this machine's bytes of the content the
   * window already knows (`stored`, `sha256`), saved without asking the server.
   */
  cloud?: {
    read(revision: FileRevision, context: FileContext): Promise<FileBytes>
    preview(revision: FileRevision, context: FileContext): Promise<{ url: string; expiresAt: number } | Uint8Array>
    expiredPreview(preview: FilePreview, context: FileContext): Promise<Uint8Array>
    download(scope: number, context: FileContext, name: string, known: KnownBytes | null): Promise<{ saved: boolean; revision?: FileRevision } | { status: string }>
    openWith(context: FileContext, name: string, known: KnownBytes | null, folder?: string): Promise<{ saved: boolean; revision?: FileRevision } | { status: string }>
  }
}

/** `path`: where this machine keeps them, cloned rather than copied byte by byte. */
type KnownBytes = { bytes: FileBytes & { path?: string }; sha256: string }

type FileHandle = {
  scope: number
  epoch: number
  owner: string
  file?: FileBytes
  release?: () => void
  url?: string
  context?: string
}

type NativeFileReadRequest = {
  pick?: FilePick | 'menu'
  op: string
  id?: string
  revision?: FileRevision
  offset?: number
  length?: number
  progress?: string
  sha256?: string
  contentType?: string
  read?: string
  preview?: FilePreview
  name?: string
  /** Open-with: the group the file is in, named as the window shows it. */
  folder?: string
}

type ReportReadProgress = (progress: { id: string; done: number; total: number; stalled?: true }) => void
type Reader = { scope: number; owner: string; epoch: number; key: string }

function readProgress(name: string | undefined, report: ReportReadProgress | undefined): Pick<FileContext, 'progress'> {
  return typeof name === 'string' && report
    ? { progress: (done, total, stalled) => report({ id: name, done, total, ...(stalled ? { stalled } : {}) }) }
    : {}
}

class NativeFileCapabilities {
  private readonly entries = new Map<string, FileHandle>()
  /** Cloud reads and saves by the window's name for them. They stop on cancellation or window close. */
  private readonly running = new Map<string, { scope: number; stop: AbortController }>()
  private readonly epochs = new Map<number, number>()
  private lastOwner: string | null = null

  constructor(private readonly deps: NativeFileHostDependencies) {}

  private epochOf(scope: number): number {
    const value = this.epochs.get(scope) ?? 0
    this.epochs.set(scope, value)
    return value
  }

  private async check(scope: number, owner: string, epoch: number): Promise<void> {
    if (!this.deps.alive(scope) || epoch !== this.epochOf(scope) || owner !== await this.deps.owner()) {
      throw new Error('File reader account or window changed')
    }
  }

  async drop(scope?: number): Promise<void> {
    const { epochs, running, entries } = this
    for (const id of scope === undefined ? epochs.keys() : [scope]) epochs.set(id, this.epochOf(id) + 1)
    for (const [id, read] of running) {
      if (scope === undefined || read.scope === scope) {
        running.delete(id)
        read.stop.abort(new Error('File reader account or window changed'))
      }
    }
    await Promise.all([...entries].filter(([, entry]) => scope === undefined || entry.scope === scope).map(async ([id, entry]) => {
      entries.delete(id)
      entry.release?.()
      await entry.file?.dispose()
    }))
  }

  private async entryFor(scope: number, id: string): Promise<FileHandle> {
    const entry = this.entries.get(id)
    if (!entry || entry.scope !== scope) throw new Error('File handle is unavailable')
    await this.check(scope, entry.owner, entry.epoch)
    return entry
  }

  async place(scope: number, request: FolderUploadRequest, report: (event: FolderUploadProgress) => void) {
    const { owner, id } = request
    const key = `place:${scope}:${id}`
    const epoch = this.epochOf(scope)
    if (!owner || !id || this.running.has(key) || !this.deps.attachments) throw new Error('Attachment uploader is unavailable')
    // Register before the first await so a cancel immediately after invoke cannot get lost.
    const stop = new AbortController()
    this.running.set(key, { scope, stop })
    try {
      await this.check(scope, owner, epoch)
      const result = await this.deps.attachments.place(request, stop.signal, report)
      await this.check(scope, owner, epoch)
      return result
    } finally {
      if (this.running.get(key)?.stop === stop) this.running.delete(key)
    }
  }

  cancelPlacement(scope: number, id: string) {
    this.running.get(`place:${scope}:${id}`)?.stop.abort()
  }

  async attachment(scope: number, request: ({ op: 'declare' } & AttachmentDeclareRequest) | { op: 'drop' | 'retry'; messageId: string }) {
    const { deps } = this
    const epoch = this.epochOf(scope), owner = await deps.owner()
    if (!owner || !deps.attachments) throw new Error('Attachment uploader is unavailable')
    await this.check(scope, owner, epoch)
    const result = request.op === 'declare' ? (await deps.attachments.declare(request)).declared
      : await deps.attachments[request.op](request.messageId)
    await this.check(scope, owner, epoch)
    return result
  }

  /**
   * With `file`: publish it from this device, or null when this device uploads what it sends; `files`: several, with
   * their messages, as one send. Without either: whether this device keeps what it sends (`publication`).
   */
  async publish(scope: number, request: { chatId: string; file?: SelectedProjectFile; message?: ProjectFileMessage; files?: { file: SelectedProjectFile; message: ProjectFileMessage }[] }) {
    const { deps } = this
    const epoch = this.epochOf(scope)
    const owner = await deps.owner()
    if (!owner || !deps.publish || request.files && !deps.publishSend || !request.file && !request.files && !deps.publication) throw new Error('File publisher is unavailable')
    await this.check(scope, owner, epoch)
    const row = request.files ? await deps.publishSend!(request.chatId, request.files, owner)
      : request.file ? await deps.publish(request.chatId, request.file, owner, request.message)
      : await deps.publication!(request.chatId, owner)
    await this.check(scope, owner, epoch)
    return row
  }

  async ownerChanged(owner: string | null): Promise<void> {
    if (owner !== this.lastOwner) {
      this.lastOwner = owner
      await this.drop()
    }
  }

  /** `progress`: the reader's name for this read; `report` hands it how far the bytes have come (`files:read-progress`). */
  async read(scope: number, context: FileContext, request: NativeFileReadRequest, report?: ReportReadProgress) {
    const epoch = this.epochOf(scope)
    const owner = await this.deps.owner()
    if (!owner || context.actor.accountId !== owner) throw new Error('File reader is not signed in')
    const key = JSON.stringify([context.actor.accountId, context.actor.actorId, fileRefKey(context.ref)])
    const reader = { scope, owner, epoch, key }
    switch (request.op) {
      case 'file-actions':
        if (!this.deps.fileActions) throw new Error('Desktop file actions are unavailable')
        await this.check(scope, owner, epoch)
        return this.deps.fileActions(context, request.pick, scope)
      case 'cloud':
      case 'cloud-preview':
      case 'cloud-expired-preview':
      case 'download':
      case 'open-with':
        return this.readCloud(reader, context, request, report)
      case 'cancel':
        return this.cancelRead(scope, request.read)
      case 'known':
      case 'refused':
      case 'sent':
        return this.recordedFile(context, request)
      case 'stored':
        return this.readStored(reader, request)
      case 'local':
      case 'open':
      case 'ssh':
        return this.readLocal(reader, context, request, report)
      default:
        return this.readHandle(reader, request)
    }
  }

  /** This machine's bytes, verified: kept for this reader at an address until it disposes them. */
  private async served({ scope, owner, epoch, key }: Reader, sha256: string, contentType: string, file: FileBytes) {
    try {
      await this.check(scope, owner, epoch)
      const { url, release } = await this.deps.serve(sha256, contentType, file)
      const id = randomUUID()
      this.entries.set(id, { scope, epoch, owner, context: key, file, release, url })
      return { id, size: file.size, url }
    } catch (error) { await file.dispose(); throw error }
  }

  /** Download and open-with both save the file on this machine; this machine's bytes (`stored`) go first. */
  private async saveCloud(cloud: NonNullable<NativeFileHostDependencies['cloud']>, scope: number, reading: FileContext, request: NativeFileReadRequest) {
    const bytes = request.sha256 ? await this.deps.stored?.(request.sha256) ?? null : null
    const known = bytes ? { bytes, sha256: request.sha256! } : null
    return request.op === 'download' ? await cloud.download(scope, reading, request.name!, known)
      : await cloud.openWith(reading, request.name!, known, typeof request.folder === 'string' ? request.folder : undefined)
  }

  private async readCloud(reader: Reader, context: FileContext, request: NativeFileReadRequest, report?: ReportReadProgress) {
    const { scope, owner, epoch, key } = reader
    const { deps, running, entries } = this
    // A failure comes back as a value (`fileReadFailure`): the reader branches on its kind, which an invoke error loses.
    const cloud = deps.cloud
    const name = request.read
    if (!cloud || typeof name !== 'string' || running.has(name)) throw new Error('Cloud file reads are unavailable')
    const saving = request.op === 'download' || request.op === 'open-with'
    if (saving && (typeof request.name !== 'string' || !request.name)) throw new Error('A download needs its file name')
    const stop = new AbortController()
    running.set(name, { scope, stop })
    const named = request.progress
    const reading: FileContext = { ...context, signal: stop.signal, ...readProgress(named, report) }
    try {
      if (saving) return await this.saveCloud(cloud, scope, reading, request)
      if (request.op === 'cloud-expired-preview') {
        const bytes = await cloud.expiredPreview(request.preview!, reading)
        await this.check(scope, owner, epoch)
        return { bytes }
      }
      const revision = request.revision!
      requireFileRevision(revision)
      if (request.op === 'cloud-preview') {
        const shown = await cloud.preview(revision, reading)
        await this.check(scope, owner, epoch)
        return shown instanceof Uint8Array ? { bytes: shown } : shown
      }
      const file = await cloud.read(revision, reading)
      // The verified copy, at its address; a historical object without a sha is read over this channel instead.
      const flags = file.acknowledged ? { ack: true } : {}
      if (revision.sha256) return { ...await this.served(reader, revision.sha256, revision.content_type, file), ...flags }
      try { await this.check(scope, owner, epoch) } catch (error) { await file.dispose(); throw error }
      const id = randomUUID()
      entries.set(id, { scope, epoch, owner, context: key, file })
      return { id, size: file.size, ...flags }
    } catch (error) {
      return { failed: fileReadFailure(error) }
    } finally {
      running.delete(name)
    }
  }

  private cancelRead(scope: number, name: string | undefined): void {
    const read = typeof name === 'string' ? this.running.get(name) : undefined
    if (read?.scope === scope) read.stop.abort(new Error('File read cancelled'))
  }

  private async recordedFile(context: FileContext, request: NativeFileReadRequest) {
    const { deps } = this
    // The file a ref names (`item_id`): as this machine knows it, one this account sent, one refused.
    if (request.op === 'known' || request.op === 'refused') {
      if (!('item_id' in context.ref) || !deps.records) return null
      if (request.op === 'known') return await deps.records.known(context.ref.item_id)
      await deps.records.refused(context.ref.item_id)
      return null
    }
    if (request.op === 'sent') {
      if (request.revision) await deps.records?.sent(request.revision, context.actor)
      return null
    }
  }

  private async readStored(reader: Reader, request: NativeFileReadRequest) {
    const sha256 = request.sha256!
    const file = await this.deps.stored?.(sha256) ?? null
    return file ? this.served(reader, sha256, typeof request.contentType === 'string' ? request.contentType : '', file) : null
  }

  private async readLocal(reader: Reader, context: FileContext, request: NativeFileReadRequest, report?: ReportReadProgress) {
    const { scope, owner, epoch, key } = reader
    const { deps, entries } = this
    const named = request.progress
    if (typeof named === 'string' && report) context = { ...context, progress: (done, total, stalled) => report({ id: named, done, total, ...(stalled ? { stalled } : {}) }) }
    const local = request.op === 'ssh' ? null : await deps.local(context)
    await this.check(scope, owner, epoch)
    if (request.op === 'local') return local?.revision ?? null
    const revision = request.revision!
    requireFileRevision(revision)
    if (local && JSON.stringify([local.revision.item_id, local.revision.sha256, local.revision.size_bytes]) !==
      JSON.stringify([revision.item_id, revision.sha256, revision.size_bytes])) throw new Error('Local file revision changed')
    let file: FileBytes | null | undefined
    // A read over the device link fails as a value (`fileReadFailure`), as a cloud read does: the window branches on its
    // kind (a dropped line's NETWORK_ERROR), which an invoke error loses.
    if (request.op === 'ssh') try { file = await deps.ssh(revision, context) } catch (error) { return { failed: fileReadFailure(error) } }
    else file = await local?.open()
    if (!file) return null
    if (request.op === 'open') return this.served(reader, revision.sha256!, revision.content_type, file)
    try { await this.check(scope, owner, epoch) } catch (error) { await file.dispose(); throw error }
    const id = randomUUID()
    entries.set(id, { scope, epoch, owner, context: key, file })
    return { id, size: file.size }
  }

  private async readHandle({ scope, owner, key }: Reader, request: NativeFileReadRequest) {
    const entry = await this.entryFor(scope, request.id!)
    if (!entry.file || entry.context !== key) throw new Error('File handle belongs to another reader')
    if (request.op === 'dispose') {
      this.entries.delete(request.id!)
      entry.release?.()
      await entry.file.dispose()
      return
    }
    // Bytes shown before the server acknowledged the read: how that acknowledgement ended, as a value.
    if (request.op === 'ack') {
      try {
        await entry.file.acknowledged
        return null
      } catch (error) {
        return { failed: fileReadFailure(error) }
      }
    }
    if (request.op !== 'read') throw new Error('Unknown file operation')
    if (entry.url) throw new Error('This file is read at its address')
    requireFileRange(entry.file.size, request.offset!, request.length!)
    let bytes: Uint8Array
    try { bytes = await entry.file.read(request.offset!, request.length!) } catch (error) { return { failed: fileReadFailure(error) } }
    await this.check(scope, owner, entry.epoch)
    return bytes
  }
}

/** Opaque capabilities stay within the issuing renderer and account. Bytes use the existing invoke bus. */
export function createNativeFileHost(deps: NativeFileHostDependencies) {
  const host = new NativeFileCapabilities(deps)
  return {
    drop: host.drop.bind(host),
    place: host.place.bind(host),
    cancelPlacement: host.cancelPlacement.bind(host),
    attachment: host.attachment.bind(host),
    publish: host.publish.bind(host),
    ownerChanged: host.ownerChanged.bind(host),
    read: host.read.bind(host),
  }
}

/** Bind lifetime to the existing WebContents; no additional connection or service is created. */
export function registerNativeFileIpc(ipc: IpcMain, host: ReturnType<typeof createNativeFileHost>, warn: (error: unknown) => void) {
  const bound = new Set<number>()
  const scope = (event: IpcMainInvokeEvent) => {
    const id = event.sender.id
    if (!bound.has(id)) {
      bound.add(id)
      const close = () => { bound.delete(id); event.sender.removeListener('destroyed', close); event.sender.removeListener('render-process-gone', close); void host.drop(id).catch(warn) }
      event.sender.once('destroyed', close); event.sender.once('render-process-gone', close)
    }
    return id
  }
  ipc.handle('files:publish', async (event, row: Parameters<typeof host.publish>[1]) => {
    try { return await host.publish(scope(event), row) } catch (error) {
      warn(error)
      // A folder rule's refusal keeps its code and the statement that refused (DETAIL) across the IPC boundary, which
      // keeps only an error's message: the sender is told what the rule says, as an upload's refusal tells it.
      const { hint, details } = error as { hint?: unknown; details?: unknown }
      if (hint === 'workspace_rule_denied') return { refused: { code: hint, message: (error as Error).message, details: typeof details === 'string' ? details : undefined } }
      const code = transferRefusalCode(error)
      if (code) return { refused: { code, message: (error as Error).message } }
      throw error
    }
  })
  const upload = async (run: () => Promise<unknown>) => {
    try { return await run() } catch (error) {
      // The server's refusal (too_large, denied, …) keeps its status and code across the IPC boundary, as a folder
      // rule's does on publish: the sender is told why this file did not go.
      if (!(error instanceof AttachmentsError)) throw error
      return { refused: { route: error.route, status: error.status, code: error.code, message: error.reason, details: error.details, limitBytes: error.limitBytes } }
    }
  }
  ipc.handle('attachments:declare', (event, row: AttachmentDeclareRequest) =>
    upload(() => host.attachment(scope(event), { ...row, op: 'declare' })))
  ipc.handle('attachments:place', (event, row: FolderUploadRequest) =>
    upload(() => host.place(scope(event), row, progress => {
      if (!event.sender.isDestroyed()) event.sender.send('attachments:place-progress', progress)
    })))
  ipc.handle('attachments:cancel-place', (event, id: string) => host.cancelPlacement(scope(event), id))
  ipc.handle('attachments:drop', (event, row: { messageId: string }) => host.attachment(scope(event), { ...row, op: 'drop' }))
  ipc.handle('attachments:retry', (event, row: { messageId: string }) => host.attachment(scope(event), { ...row, op: 'retry' }))
  ipc.handle('files:read', (event, row: FileContext & Parameters<typeof host.read>[2]) => host.read(scope(event), { actor: row.actor, ref: row.ref, ...(row.reader && { reader: row.reader }) }, row,
    (progress) => { if (!event.sender.isDestroyed()) event.sender.send('files:read-progress', progress) }))
}
