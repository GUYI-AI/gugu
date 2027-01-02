import { ATTACHMENTS_FOLDER } from '@gugu/core/shared/attachmentFolderLine'
import { openAsBlob } from 'node:fs'
import { readUploadFile, uploadFileInfo } from './uploadFileRead'
import { attachmentSha256, declareAttachment, placeAttachment, withUploadedAttachment, type AttachmentsEndpoint, type DeclaredAttachment } from '@gugu/core/cloud/attachmentsApi'
import { createDeclaredUploads, type DeclaredUploadProgress, type UploadRetry } from '@gugu/core/cloud/declaredUploads'
import { localCopy, recordFileOrigin, storeBytes } from '@gugu/core/local/files/fileSnapshots'
import type { SelectedProjectFile } from './projectFilePublication'

export type FolderUploadRequest = { file: SelectedProjectFile; chatId: string; owner: string; id: string }
export type FolderUploadProgress = { id: string; loaded: number; total: number }

async function readSelected(file: SelectedProjectFile) {
  const path = file.data ? null : (await uploadFileInfo(file.path)).target
  const read = async () => {
    const bytes = path ? await openAsBlob(path, { type: file.contentType }) : new Blob([file.data!], { type: file.contentType })
    if (bytes.size !== file.size) throw new Error('Attachment file size changed')
    return { bytes, sha256: await attachmentSha256(bytes) }
  }
  const selected = path ? await readUploadFile(path, read) : await read()
  return { ...selected, path }
}

export type AttachmentDeclareRequest = { file: SelectedProjectFile; chatId: string; as: string; messageId: string }
export interface AttachmentUploadIpc {
  invoke(channel: 'attachments:declare', request: AttachmentDeclareRequest): Promise<DeclaredAttachment>
  invoke(channel: 'attachments:drop' | 'attachments:retry', request: { messageId: string }): Promise<void>
}
export type AttachmentProgressEvent = DeclaredUploadProgress & { messageId: string; done?: boolean
  /** Said again on `resume` for a page that may have lost it: how the transfer stands, not news. */
  replay?: boolean }
const RETRY_FIRST_MS = 5_000, RETRY_MAX_MS = 600_000
/** Main has no link to tell it of a break: it asks less and less often, and `resume` at sign-in or on recovery goes at once. */
function doublingRetry(): UploadRetry {
  let timer: ReturnType<typeof setTimeout> | null = null, delay = 0
  return {
    failed(run) {
      if (timer) return
      delay = Math.min(delay ? delay * 2 : RETRY_FIRST_MS, RETRY_MAX_MS)
      timer = setTimeout(() => { timer = null; run() }, delay)
    },
    done() {
      if (timer) clearTimeout(timer)
      timer = null; delay = 0
    },
  }
}
export function createAttachmentUploadHost(deps: {
  account(): Promise<{ id: string; home: string; endpoint(): Promise<AttachmentsEndpoint> } | null>
  progress(event: AttachmentProgressEvent): void
  warn(error: unknown): void
  result?(result: { messageId: string; attempt: number; elapsedMs: number; outcome: 'success' | 'failed' }): void
}) {
  let current: { id: string; home: string; queue: ReturnType<typeof createDeclaredUploads> } | null = null
  const latest = new Map<string, { event: AttachmentProgressEvent; started: number }>()
  async function runtime() {
    const account = await deps.account()
    if (current?.id !== account?.id) { current?.queue.dispose(); current = null; latest.clear() }
    if (!account) return null
    if (!current) current = { id: account.id, home: account.home, queue: createDeclaredUploads({
      again: doublingRetry(),
      endpoint: async () => {
        const now = await deps.account()
        if (now?.id !== account.id) throw new Error('Attachment upload account changed')
        return { ...await now.endpoint(), getAccessToken: async () => {
          const fresh = await deps.account()
          if (fresh?.id !== account.id) throw new Error('Attachment upload account changed')
          return (await fresh.endpoint()).token
        } }
      },
      copyOf: async sha => (await localCopy(account.home, sha, true))?.blob ?? null, warn: deps.warn,
      progress: (messageId, progress) => {
        if (current?.id !== account.id) return
        const previous = latest.get(messageId)
        const started = previous && !(previous.event.failed && progress && !progress.failed) ? previous.started : performance.now()
        const event = progress ? { ...progress, messageId } : previous ? { ...previous.event, done: true } : null
        if (!event) return
        if (progress) latest.set(messageId, { event, started })
        else latest.delete(messageId)
        if (!progress || progress.failed) deps.result?.({ messageId, attempt: event.attempt, elapsedMs: Math.round(performance.now() - started), outcome: progress?.failed ? 'failed' : 'success' })
        deps.progress(event)
      },
    }) }
    return current
  }
  return {
    async place(request: FolderUploadRequest, signal: AbortSignal, report: (event: FolderUploadProgress) => void) {
      const { file, chatId, owner, id } = request
      const endpoint = async () => {
        signal.throwIfAborted()
        const account = await deps.account()
        if (!account || account.id !== owner) throw new Error('Attachment upload account changed')
        return account.endpoint()
      }
      const target = await endpoint()
      const { bytes, sha256 } = await readSelected(file)
      const { name, contentType } = file
      return withUploadedAttachment(target, { bytes, sha256, name, contentType }, { chat_id: chatId, as: owner },
        async staging_key => {
          const fresh = await endpoint()
          signal.throwIfAborted()
          const item = await placeAttachment(fresh, { staging_key, chat_id: chatId, file_name: name,
            folder: ATTACHMENTS_FOLDER, as_user_id: owner, content_type: contentType })
          if (typeof item.id !== 'string' || !item.id) throw new Error('Missing folder file id')
          return { id: item.id, filename: typeof item.filename === 'string' ? item.filename : name }
        }, { signal, onProgress: ({ loaded, total }) => report({ id, loaded, total: total ?? bytes.size }) })
    },
    async declare(request: AttachmentDeclareRequest): Promise<{ declared: DeclaredAttachment; uploaded: Promise<void> }> {
      const host = await runtime()
      if (!host) throw new Error('Attachment uploader is not signed in')
      const { file } = request
      const { path, bytes, sha256 } = await readSelected(file)
      // A file on this disk is uploaded from where it is, not copied; a pasted one has no other home, so the store keeps it.
      if (path) await recordFileOrigin(host.home, sha256, path)
      else await storeBytes(host.home, sha256, file.name, bytes)
      const account = await deps.account()
      if (account?.id !== host.id) throw new Error('Attachment upload account changed')
      // These very bytes go up: a file-backed Blob refuses to read once its file changes (`ORIGINAL_CHANGED`).
      const copy = bytes
      const declared = await declareAttachment(await account.endpoint(), { bytes: copy, name: file.name, contentType: file.contentType, sha256 },
        { chat_id: request.chatId, as: request.as, request_id: request.messageId })
      if (current !== host) throw new Error('Attachment upload account changed')
      const uploaded = host.queue.begin({ messageId: request.messageId, chatId: request.chatId, as: request.as, pendingKey: declared.staging_key, sha256,
        name: file.name, contentType: file.contentType, size: file.size }, copy, declared.plan ?? null)
      // A caller may fail its commit before awaiting this attempt; the queue still owns its retries.
      void uploaded.catch(() => {})
      return { declared: { staging_key: declared.staging_key, sha256, size_bytes: declared.size_bytes }, uploaded }
    },
    async drop(messageId: string) {
      const host = await runtime(), previous = latest.get(messageId)
      latest.delete(messageId)
      if (previous) deps.progress({ ...previous.event, done: true })
      host?.queue.drop(messageId)
    },
    async retry(messageId: string) { await (await runtime())?.queue.retry(messageId) },
    async resume() {
      const host = await runtime()
      for (const { event } of latest.values()) deps.progress({ ...event, replay: true })
      await host?.queue.resume()
    },
    dispose() { current?.queue.dispose(); current = null; latest.clear() },
  }
}
