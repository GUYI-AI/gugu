// Desktop is a client of the account's main-process queue; Android hosts the same queue in its renderer.
import { createDeclaredUploads, type AttachmentUploadTask, type DeclaredUploadProgress } from '@gugu/core/cloud/declaredUploads'
import type { AttachmentUploadPlan } from '@gugu/core/cloud/attachmentsApi'
import type { AttachmentProgressEvent } from '../../../electron/attachmentUploadHost'
import { attachmentSendTiming } from '../attachmentSendTiming'
import { xhrAttachmentUpload } from '../attachmentUploadTransport'
import { failAttachmentUploadProgress, setAttachmentUploadProgress } from '../attachmentUploadProgress'
import { noteAttachmentChanged } from '../attachmentChanges'
import { rendererLogger } from '../log'

const log = rendererLogger('chat/attachment-uploads')
const timings = new Map<string, ReturnType<typeof attachmentSendTiming>>()
const copies = new Map<string, Blob>(), shas = new Map<string, string>()
const warn = (error: unknown) => log.warn({ error: String(error) }, 'Attachment upload host failed')
const native = globalThis.window?.electronAPI
const invoke = (channel: string, messageId?: string) => native!.invoke(channel, messageId ? { messageId } : {})
function progress(messageId: string, value?: DeclaredUploadProgress) {
  if (!native && value && !timings.has(messageId)) timings.set(messageId, attachmentSendTiming(messageId, value.chatId ?? ''))
  if (!value || value.failed) {
    timings.get(messageId)?.finish(value?.failed ? 'failed' : 'success', 'bytes')
    timings.delete(messageId)
  }
  if (value) {
    if (shas.get(messageId) !== value.sha256) {
      shas.set(messageId, value.sha256)
      void import('../attachmentLocalCopies').then(async ({ localAttachmentCopy }) => {
        const file = await localAttachmentCopy(value.sha256)
        if (shas.get(messageId) !== value.sha256) return
        if (file) { copies.set(messageId, file); noteAttachmentChanged(messageId, 'local') }
        else shas.delete(messageId)
      }).catch(error => { if (shas.get(messageId) === value.sha256) shas.delete(messageId); warn(error) })
    }
    if (value.failed) failAttachmentUploadProgress(messageId, value.final ? undefined : () => { void retry(messageId).catch(warn) }, value.reason)
    else setAttachmentUploadProgress(messageId, value)
  } else {
    copies.delete(messageId); shas.delete(messageId)
    setAttachmentUploadProgress(messageId)
  }
}
const local = native ? null : createDeclaredUploads({
  endpoint: async () => ({ ...await (await import('../attachmentServer')).attachmentsEndpoint(), upload: xhrAttachmentUpload }),
  copyOf: async sha => (await import('../attachmentLocalCopies')).localAttachmentCopy(sha), progress, warn,
})
native?.eventOn('attachments:progress', value => {
  const event = value as AttachmentProgressEvent
  progress(event.messageId, event.done ? undefined : event)
})
const retry = (messageId: string): Promise<unknown> => native ? invoke('attachments:retry', messageId) : local!.retry(messageId)
/** A batch starts each accepted upload before its shared commit, so finish waits for the declaration. */
export function beginBatchUpload(task: AttachmentUploadTask, file: Blob, plan: AttachmentUploadPlan | null): Promise<void> {
  if (!local) throw new Error('Desktop attachment uploads begin in the native host')
  return local.begin(task, file, plan, true)
}
// Where the renderer hosts the queue: prepared files whose message has not committed yet (desktop main holds its own).
const held = new Map<string, { task: Omit<AttachmentUploadTask, 'pendingKey'>; file: Blob }>()
export function holdAttachmentUpload(task: Omit<AttachmentUploadTask, 'pendingKey'>, file: Blob): void {
  if (!local) throw new Error('Desktop attachment uploads are held by the native host')
  held.set(task.messageId, { task, file })
}
/**
 * The message committed with its upload key and plan: its bytes go up behind it. Bytes this run no longer holds (a
 * restart), or a message read back with no key (a send whose answer was lost), resume as any pending upload does.
 */
export async function beginAttachmentUpload(messageId: string, stagingKey: string | null, plan: AttachmentUploadPlan | null): Promise<void> {
  if (native) return void await native.invoke('attachments:begin', { messageId, stagingKey, plan })
  const prepared = held.get(messageId)
  held.delete(messageId)
  if (!prepared || !stagingKey) return local!.retry(messageId)
  void local!.begin({ ...prepared.task, pendingKey: stagingKey }, prepared.file, plan)
}
export function dropAttachmentUpload(messageId: string): void {
  timings.delete(messageId)
  held.delete(messageId)
  if (native) void invoke('attachments:drop', messageId).catch(warn)
  else local!.drop(messageId)
  progress(messageId)
}
/** Where the renderer hosts the queue (the phone, the web). On desktop the main process resumes on its own, at sign-in. */
export async function resumeAttachmentUploads(): Promise<void> {
  await local?.resume()
}
export const resumingCopy = (messageId: string): Blob | null => copies.get(messageId) ?? null
