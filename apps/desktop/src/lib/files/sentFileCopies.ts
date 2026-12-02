import { parseAttachmentContent, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { PendingLease } from '@gugu/session-shared'
import type { LocalPicture } from './imagePreview'
import { createManagedSource } from '@gugu/session-wire/util'

/** An unused thumbnail stays available for the same interval whether sent here or read here. */
export const THUMB_GC_MS = 30 * 60_000

type SentFile = { file: Blob; messageId: string; previewUrl: string; picture?: LocalPicture; releasePreview: () => void; committedKey?: string }
type LocalCopy = { file: Blob; messages: Map<string, SentFile>; task?: boolean }
const bySource = new Map<string, LocalCopy>()
const sending = new Map<string, { sent: SentFile; lease: PendingLease<SentFile> }>()

const keyOf = (source: AttachmentSource): string | null =>
  source.kind === 'url' ? `url:${source.url}` : source.kind === 'item' ? `item:${source.itemId}@${source.version}` : source.kind === 'message' ? `msg:${source.messageId}` : null

function localCopy(key: string, file: Blob): LocalCopy {
  let copy = bySource.get(key)
  if (!copy) {
    copy = { file, messages: new Map() }
    bySource.set(key, copy)
  }
  return copy
}

// The outbox and visible thumbnails hold the same display address. The receipt adds an alias for the
// committed version. Releasing the last holder starts the usual idle retention, including on a chat switch.
function createSentFiles() {
  return createManagedSource<string, SentFile, SentFile>({
    key: id => id,
    graceMs: THUMB_GC_MS,
    async create(_id, sent, scope) {
      const previewKey = `url:${sent.previewUrl}`
      localCopy(previewKey, sent.file).messages.set(sent.messageId, sent)
      scope.add(() => {
        for (const key of [previewKey, sent.committedKey]) {
          if (!key) continue
          const copy = bySource.get(key)
          if (!copy || copy.messages.get(sent.messageId) !== sent) continue
          copy.messages.delete(sent.messageId)
          if (!copy.messages.size && !copy.task) bySource.delete(key)
        }
        sent.releasePreview()
      })
      return sent
    },
  })
}
let files = createSentFiles()

export function holdSentFile(messageId: string, file: Blob, previewUrl: string, picture?: LocalPicture, releasePreview = () => URL.revokeObjectURL(previewUrl)): void {
  const sent = { file, previewUrl, picture, messageId, releasePreview }
  sending.set(messageId, { sent, lease: files.acquire(messageId, sent) })
}

/** A new task's attachment, named before it is placed. */
export function holdSentItem(itemId: string, version: number, file: Blob): void {
  localCopy(`item:${itemId}@${version}`, file).task = true
}

export function sentFileCopy(source: AttachmentSource): Blob | null {
  const key = keyOf(source)
  return key ? bySource.get(key)?.file ?? null : null
}

export function sentFileOf(messageId: string): Blob | null {
  return sending.get(messageId)?.sent.file ?? files.peek(messageId)?.file ?? null
}

/** A committed projection may reach the timeline before the outbox receives its receipt. */
export function sentFilePreview(source: AttachmentSource, messageId?: string): SentFile | undefined {
  const key = keyOf(source)
  if (!key) return
  const messages = bySource.get(key)?.messages
  const sent = (messageId && messages?.get(messageId)) || messages?.values().next().value
  if (sent) return sent
  if (!messageId || !sending.has(messageId) || (source.kind !== 'item' && source.kind !== 'message')) return
  return sending.get(messageId)?.sent
}

export function retainSentPreview(sent: SentFile): (() => void) | undefined {
  if (sending.get(sent.messageId)?.sent !== sent && files.peek(sent.messageId) !== sent) return
  const lease = files.acquire(sent.messageId, sent)
  return () => { void lease.release() }
}

export function adoptSentFile(messageId: string, committed: MessageItem): void {
  const pending = sending.get(messageId)
  if (!pending) return
  const { sent, lease } = pending
  const source = parseAttachmentContent(committed.content, committed)?.source
  const key = source && keyOf(source)
  if (key) {
    sent.committedKey = key
    localCopy(key, sent.file).messages.set(messageId, sent)
  }
  sending.delete(messageId)
  void lease.release()
}

export function dropSentFile(messageId: string): void {
  sending.delete(messageId)
  void files.invalidate(messageId)
}

export function forgetSentFiles(): void {
  bySource.clear()
  sending.clear()
  void files.dispose()
  files = createSentFiles()
}
