// The server lists the upload duties and their original keys; this device keeps the bytes and caches the live plan.
import { AttachmentsError, declaredUploadState, finishDeclaredAttachment, pendingAttachmentUploads, retryableAttachmentError, type AttachmentsEndpoint, type AttachmentUploadPlan, type DeclaredUploadState } from './attachmentsApi'
import { transferRefusalReason } from './transferBudget'

export type AttachmentUploadTask = { messageId: string; chatId: string; as: string; pendingKey: string; sha256: string; name: string; contentType: string; size: number }
export type DeclaredUploadProgress = { sha256: string; name: string; chatId?: string; loaded: number; total: number; attempt: number; failed?: boolean; final?: boolean; reason?: string }
export type UploadRetry = {
  /** Something did not get through: `run` tries it again when its turn comes. Failing again before that does not move the turn. */
  failed(run: () => void): void
  /** Nothing waits any more. */
  done(): void
}
type DeclaredUploadHost = {
  endpoint(): Promise<AttachmentsEndpoint>
  copyOf(sha256: string): Promise<Blob | null>
  progress(messageId: string, progress?: DeclaredUploadProgress): void
  /** When to try again what did not get through: all of it together, so one read of what is owed serves every file. */
  again: UploadRetry
  warn?(error: unknown): void
}
/** The failure's reason when the file being uploaded changed or went away before its bytes were up. */
export const ORIGINAL_CHANGED = 'original_changed'
/** A file-backed Blob refuses to read once its file changed (`NotReadableError`); a host's copy says so by its code. */
const originChanged = (error: unknown) => (error as { name?: string } | null)?.name === 'NotReadableError' || (error as { code?: string } | null)?.code === ORIGINAL_CHANGED
const FINISH_WAIT_MS = 120_000
export function createDeclaredUploads(host: DeclaredUploadHost) {
  const running = new Map<string, Promise<void>>()
  const permits = new Map<string, { pendingKey: string; upload: DeclaredUploadState }>()
  // False until a late prepare or running upload has observed the cancellation.
  const dropped = new Map<string, boolean>()
  const controllers = new Set<AbortController>()
  const authWaiting = new Set<string>(), wakeAfterRun = new Set<string>()
  const retrying = new Set<string>(), terminal = new Set<string>(), requested = new Set<string>()
  let resuming: Promise<void> | null = null, allRequested = false, closed = false
  /** One that is under way says itself how it ended. */
  function settleRetry() {
    if (!retrying.size) host.again.done()
    else if ([...retrying].some(id => !running.has(id))) tryAgain()
  }
  function tryAgain() {
    if (!closed) host.again.failed(() => { void resume().catch(() => undefined) })
  }
  function begin(session: AttachmentUploadTask, file: Blob, plan: AttachmentUploadPlan | null): Promise<void> {
    if (closed) return Promise.reject(new Error('Attachment upload host stopped'))
    if (dropped.has(session.messageId)) { dropped.set(session.messageId, true); return Promise.resolve() }
    const current = running.get(session.messageId)
    if (current) return current
    authWaiting.delete(session.messageId)
    const run = upload(session, file, plan).finally(() => {
      running.delete(session.messageId)
      if (dropped.has(session.messageId)) dropped.set(session.messageId, true)
      const woken = wakeAfterRun.delete(session.messageId)
      if (woken && authWaiting.has(session.messageId) && !dropped.has(session.messageId)) void resume(session.messageId).catch(() => undefined)
    })
    running.set(session.messageId, run)
    run.catch(() => undefined) // The caller and progress report the error; the server retains the pending duty.
    return run
  }
  function drop(messageId: string) {
    dropped.set(messageId, running.has(messageId))
    permits.delete(messageId)
    retrying.delete(messageId); terminal.delete(messageId); authWaiting.delete(messageId); wakeAfterRun.delete(messageId); settleRetry()
    host.progress(messageId)
  }
  function resume(messageId?: string): Promise<void> {
    if (closed) return Promise.resolve()
    if (messageId) requested.add(messageId)
    else allRequested = true
    // Coalesce calls from one turn, while retaining a wakeup that arrives during a server read.
    return resuming ??= Promise.resolve().then(async () => {
      while (!closed && (allRequested || requested.size)) {
        const only = allRequested ? null : new Set(requested)
        allRequested = false; requested.clear()
        await readPending(only)
      }
    }).finally(() => {
      resuming = null
      if (!closed && (allRequested || requested.size)) void resume().catch(() => undefined)
    })
  }
  async function readPending(only: Set<string> | null) {
    if (closed) return
    try {
      const uploads = await pendingAttachmentUploads(await host.endpoint())
      const pendingIds = new Set(uploads.map(upload => upload.message_id))
      for (const [id, observed] of dropped) if (observed && !pendingIds.has(id) && !running.has(id)) dropped.delete(id)
      for (const id of permits.keys()) {
        if (!pendingIds.has(id) && !running.has(id) && !retrying.has(id) && !authWaiting.has(id)) permits.delete(id)
      }
      for (const pending of uploads) {
        if (only && !only.has(pending.message_id)) continue
        if (closed || dropped.has(pending.message_id) || terminal.has(pending.message_id)) continue
        if (running.has(pending.message_id)) { wakeAfterRun.add(pending.message_id); continue }
        let file: Blob | null
        try { file = await host.copyOf(pending.sha256) }
        catch (error) {
          // This device sent it, and the original it owes no longer holds those bytes: the upload ends here, saying why.
          if (!originChanged(error)) throw error
          terminal.add(pending.message_id)
          host.progress(pending.message_id, { sha256: pending.sha256, name: pending.file_name ?? '', chatId: pending.chat_id, loaded: 0, total: pending.size_bytes, attempt: 1, failed: true, final: true, reason: ORIGINAL_CHANGED })
          host.warn?.(error)
          continue
        }
        if (!file || closed || dropped.has(pending.message_id)) continue
        void begin({ messageId: pending.message_id, chatId: pending.chat_id, as: pending.as, pendingKey: pending.staging_key, sha256: pending.sha256,
          name: pending.file_name ?? '', contentType: pending.content_type, size: pending.size_bytes }, file, null)
      }
      settleRetry()
    } catch (error) {
      if (!closed) {
        // The same rule as an upload: only the service's own refusal stops asking again.
        if (!(error instanceof AttachmentsError && !retryableAttachmentError(error))) tryAgain()
        host.warn?.(error)
      }
      throw error
    }
  }
  async function upload(session: AttachmentUploadTask, file: Blob, first: AttachmentUploadPlan | null) {
    let progress: DeclaredUploadProgress = { sha256: session.sha256, name: session.name, chatId: session.chatId, loaded: 0, total: session.size, attempt: 1 }
    host.progress(session.messageId, progress)
    const controller = new AbortController()
    controllers.add(controller)
    const cached = permits.get(session.messageId)
    const upload = cached?.pendingKey === session.pendingKey ? cached.upload : declaredUploadState(session.pendingKey, session.messageId, first ?? undefined)
    permits.set(session.messageId, { pendingKey: session.pendingKey, upload })
    try {
      const endpoint = await host.endpoint()
      const finished = await finishDeclaredAttachment(endpoint, { staging_key: session.pendingKey, sha256: session.sha256, size_bytes: session.size, ...(first ? { plan: first } : {}) },
        { bytes: file.slice(0, file.size, session.contentType), name: session.name, contentType: session.contentType }, { id: session.messageId, chat_id: session.chatId, as: session.as }, {
          signal: controller.signal,
          upload,
          onProgress: (transfer, attempt) => {
            progress = { sha256: session.sha256, name: session.name, chatId: session.chatId, loaded: transfer.loaded, total: transfer.total ?? session.size, attempt }
            host.progress(session.messageId, progress)
          },
          declarationWaitMs: FINISH_WAIT_MS,
          stopped: () => closed || dropped.has(session.messageId),
        })
      if (!finished || closed) return
      permits.delete(session.messageId)
      retrying.delete(session.messageId); terminal.delete(session.messageId); settleRetry()
      host.progress(session.messageId)
    } catch (error) {
      if (closed || dropped.has(session.messageId)) return
      // A missing pending row is not a terminal receipt: its commit may still be in flight.
      const missing = error instanceof AttachmentsError && error.code === 'upload_not_found'
      const changed = originChanged(error)
      const signIn = error instanceof AttachmentsError && error.status === 401
      // Only a refusal from the attachment service, or an original that no longer holds these bytes, ends the upload
      // here. Anything else (a refreshed token, a local read, a bug) waits and tries again until the server stops
      // listing the duty: its receipt expires or the server fails it.
      const final = changed || error instanceof AttachmentsError && !missing && !signIn && !retryableAttachmentError(error)
      const retryable = !final && !signIn
      // Preserve the refusal through the host boundary for the reader's language.
      const reason = changed ? ORIGINAL_CHANGED : transferRefusalReason(error) ?? undefined
      if (signIn) authWaiting.add(session.messageId)
      if (final) { permits.delete(session.messageId); terminal.add(session.messageId); retrying.delete(session.messageId); settleRetry() }
      else if (retryable) { retrying.add(session.messageId); tryAgain() }
      host.progress(session.messageId, { ...progress, failed: true, final, reason })
      host.warn?.(error)
      throw error
    } finally { controllers.delete(controller) }
  }
  return { begin, drop, retry: (messageId: string) => { terminal.delete(messageId); return resume(messageId) }, resume: () => resume(), dispose() {
    closed = true
    permits.clear()
    host.again.done()
    for (const controller of controllers) controller.abort(new Error('Attachment upload host stopped'))
  } }
}
