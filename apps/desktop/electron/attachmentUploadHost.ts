import { openAsBlob } from 'node:fs'
import { readUploadFile, uploadFileInfo } from './uploadFileRead'
import { attachmentSha256, declareAttachment, prepareDeclaredAttachment, type AttachmentsEndpoint, type AttachmentUploadPlan, type DeclaredAttachment } from '@gugu/core/cloud/attachmentsApi'
import { createDeclaredUploads, type AttachmentUploadTask, type DeclaredUploadProgress } from '@gugu/core/cloud/declaredUploads'
import { localCopy, recordFileOrigin, storeBytes } from '@gugu/core/local/files/fileSnapshots'
import type { SelectedProjectFile } from './projectFilePublication'

export type AttachmentDeclareRequest = { file: SelectedProjectFile; chatId: string; as: string; messageId: string }
/** The message's commit answered its upload key and plan (no key: a message read back, its bytes resume as after a restart). */
export type AttachmentBeginRequest = { messageId: string; stagingKey: string | null; plan: AttachmentUploadPlan | null }
export interface AttachmentUploadIpc {
  invoke(channel: 'attachments:declare', request: AttachmentDeclareRequest): Promise<DeclaredAttachment>
  invoke(channel: 'attachments:prepare', request: AttachmentDeclareRequest): Promise<{ sha256: string; size_bytes: number }>
  invoke(channel: 'attachments:begin', request: AttachmentBeginRequest): Promise<void>
  invoke(channel: 'attachments:drop' | 'attachments:retry', request: { messageId: string }): Promise<void>
}
export type AttachmentProgressEvent = DeclaredUploadProgress & { messageId: string; done?: boolean }
export function createAttachmentUploadHost(deps: {
  account(): Promise<{ id: string; home: string; endpoint(): Promise<AttachmentsEndpoint> } | null>
  progress(event: AttachmentProgressEvent): void
  warn(error: unknown): void
  result?(result: { messageId: string; attempt: number; elapsedMs: number; outcome: 'success' | 'failed' }): void
}) {
  type Runtime = { id: string; home: string; queue: ReturnType<typeof createDeclaredUploads> }
  let current: Runtime | null = null
  const latest = new Map<string, { event: AttachmentProgressEvent; started: number }>()
  // Prepared files whose message has not committed yet: their bytes wait here, by message id, for the commit's plan.
  const held = new Map<string, { host: Runtime; task: Omit<AttachmentUploadTask, 'pendingKey'>; bytes: Blob }>()
  async function runtime() {
    const account = await deps.account()
    if (current?.id !== account?.id) { current?.queue.dispose(); current = null; latest.clear(); held.clear() }
    if (!account) return null
    if (!current) current = { id: account.id, home: account.home, queue: createDeclaredUploads({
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
  /** The file read once, hashed, and kept where this device finds it again under its sha (resume, previews). */
  async function read(request: AttachmentDeclareRequest) {
    const host = await runtime()
    if (!host) throw new Error('Attachment uploader is not signed in')
    const { file } = request
    const path = file.data ? null : (await uploadFileInfo(file.path)).target
    const open = async () => {
      const bytes = path ? await openAsBlob(path, { type: file.contentType }) : new Blob([file.data!], { type: file.contentType })
      if (bytes.size !== file.size) throw new Error('Attachment file size changed')
      return { bytes, sha256: await attachmentSha256(bytes) }
    }
    const { bytes, sha256 } = path ? await readUploadFile(path, open) : await open()
    // A file on this disk is uploaded from where it is, not copied; a pasted one has no other home, so the store keeps it.
    if (path) await recordFileOrigin(host.home, sha256, path)
    else await storeBytes(host.home, sha256, file.name, bytes)
    const account = await deps.account()
    if (account?.id !== host.id) throw new Error('Attachment upload account changed')
    // These very bytes go up: a file-backed Blob refuses to read once its file changes (`ORIGINAL_CHANGED`).
    return { host, account, bytes, sha256, task: { messageId: request.messageId, chatId: request.chatId, as: request.as, sha256, name: file.name, contentType: file.contentType, size: file.size } }
  }
  return {
    /** A chat send's file: hashed and held until its message commits (`begin`); the commit asks for its permit. */
    async prepare(request: AttachmentDeclareRequest): Promise<{ sha256: string; size_bytes: number }> {
      const { host, bytes, sha256, task } = await read(request)
      const prepared = await prepareDeclaredAttachment({ bytes, contentType: task.contentType, sha256 })
      if (current !== host) throw new Error('Attachment upload account changed')
      held.set(request.messageId, { host, task, bytes })
      return prepared
    },
    /** The message committed: its bytes go up with the plan it answered. Bytes this run no longer holds resume from this device's copy. */
    async begin({ messageId, stagingKey, plan }: AttachmentBeginRequest) {
      const host = await runtime()
      if (!host) throw new Error('Attachment uploader is not signed in')
      const prepared = held.get(messageId)
      held.delete(messageId)
      if (!stagingKey || prepared?.host !== host) return host.queue.retry(messageId)
      // The queue owns its retries; failures reach the row through progress.
      void host.queue.begin({ ...prepared.task, pendingKey: stagingKey }, prepared.bytes, plan)
    },
    /** An agent's file or one of a batch: declared (its plan asked) before its commit, and its bytes begin at once. */
    async declare(request: AttachmentDeclareRequest): Promise<{ declared: DeclaredAttachment; uploaded: Promise<void> }> {
      const { host, account, bytes, sha256, task } = await read(request)
      const declared = await declareAttachment(await account.endpoint(), { bytes, contentType: task.contentType, sha256 },
        { chat_id: request.chatId, as: request.as, request_id: request.messageId })
      if (current !== host) throw new Error('Attachment upload account changed')
      const uploaded = host.queue.begin({ ...task, pendingKey: declared.staging_key }, bytes, declared.plan ?? null, true)
      // A caller may fail its commit before awaiting this attempt; the queue still owns its retries.
      void uploaded.catch(() => {})
      return { declared: { staging_key: declared.staging_key, sha256, size_bytes: declared.size_bytes }, uploaded }
    },
    async drop(messageId: string) {
      const host = await runtime(), previous = latest.get(messageId)
      latest.delete(messageId); held.delete(messageId)
      if (previous) deps.progress({ ...previous.event, done: true })
      host?.queue.drop(messageId)
    },
    async retry(messageId: string) { await (await runtime())?.queue.retry(messageId) },
    async resume() {
      const host = await runtime()
      for (const { event } of latest.values()) deps.progress(event)
      await host?.queue.resume()
    },
    dispose() { current?.queue.dispose(); current = null; latest.clear(); held.clear() },
  }
}
