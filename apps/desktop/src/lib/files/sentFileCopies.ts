import { parseAttachmentContent, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { PendingLease } from '@gugu/session-shared'
import { createManagedSource } from '@gugu/session-wire/util'

/** An unused thumbnail stays available for the same interval whether sent here or read here. */
export const THUMB_GC_MS = 30 * 60_000

type SentFile = { file: Blob; messageId: string; previewUrl: string; size?: { width: number; height: number }; releasePreview: () => void; committedKey?: string }
type LocalCopy = { file: Blob; messages: Map<string, SentFile> }
const bySource = new Map<string, LocalCopy>()
const sending = new Map<string, { sent: SentFile; lease: PendingLease<SentFile> }>()

/**
 * A folder file (`item`) can be written over after it was sent: the copy sent from here is that file only as it was sent,
 * its revision `sha256`. ❌ Key it by the item alone: a file replaced since would still read as the bytes sent.
 */
const keyOf = (source: AttachmentSource, sha256?: string | null): string | null =>
  source.kind === 'url' ? `url:${source.url}` : source.kind === 'item' ? (sha256 ? `item:${source.itemId}@${sha256}` : null) : source.kind === 'message' ? `msg:${source.messageId}` : null

function localCopy(key: string, file: Blob): LocalCopy {
  let copy = bySource.get(key)
  if (!copy) {
    copy = { file, messages: new Map() }
    bySource.set(key, copy)
  }
  return copy
}

// The outbox and visible thumbnails hold the same display address. The receipt adds an alias for the
// committed address. Releasing the last holder starts the usual idle retention, including on a chat switch.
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
          if (!copy.messages.size) bySource.delete(key)
        }
        sent.releasePreview()
      })
      return sent
    },
  })
}
let files = createSentFiles()

export function holdSentFile(messageId: string, file: Blob, previewUrl: string, size?: { width: number; height: number }, releasePreview = () => URL.revokeObjectURL(previewUrl)): void {
  const sent = { file, previewUrl, size, messageId, releasePreview }
  sending.set(messageId, { sent, lease: files.acquire(messageId, sent) })
}

/** The file that goes up in the held one's place (a photo's smaller copy): the committed message's, over the same picture. */
export function replaceSentFile(messageId: string, file: Blob): void {
  const pending = sending.get(messageId)
  if (pending) pending.sent.file = file
}

/** `sha256`: the revision of a folder file the reader means (its metadata); without it, a folder file has no sent copy. */
export function sentFileCopy(source: AttachmentSource, sha256?: string | null): Blob | null {
  const key = keyOf(source, sha256)
  return key ? bySource.get(key)?.file ?? null : null
}

export function sentFileOf(messageId: string): Blob | null {
  return sending.get(messageId)?.sent.file ?? files.peek(messageId)?.file ?? null
}

/**
 * A committed projection may reach the timeline before the outbox receives its receipt. `sha256`: as for sentFileCopy; a
 * message whose file has no revision yet (its bytes still on their way from here) has its own copy.
 */
export function sentFilePreview(source: AttachmentSource, messageId?: string, sha256?: string | null): SentFile | undefined {
  const key = keyOf(source, sha256)
  const messages = key ? bySource.get(key)?.messages : undefined
  const sent = (messageId && messages?.get(messageId)) || messages?.values().next().value
  if (sent) return sent
  if (!messageId || (source.kind !== 'item' && source.kind !== 'message')) return
  return sending.get(messageId)?.sent ?? (source.kind === 'item' && !sha256 ? files.peek(messageId) : undefined)
}

export function retainSentPreview(sent: SentFile): (() => void) | undefined {
  if (sending.get(sent.messageId)?.sent !== sent && files.peek(sent.messageId) !== sent) return
  const lease = files.acquire(sent.messageId, sent)
  return () => { void lease.release() }
}

/** `sha256`: the revision the committed row's file was sent as. */
export function adoptSentFile(messageId: string, committed: MessageItem, sha256: string | null): void {
  const pending = sending.get(messageId)
  if (!pending) return
  const { sent, lease } = pending
  const source = parseAttachmentContent(committed.content, committed)?.source
  const key = source && keyOf(source, sha256)
  if (key) {
    sent.committedKey = key
    localCopy(key, sent.file).messages.set(messageId, sent)
  }
  sending.delete(messageId)
  void lease.release()
}

/** Its sender let go: it stays readable for the usual idle interval (THUMB_GC_MS), as a delivered one does. */
export function releaseSentFile(messageId: string): void {
  const pending = sending.get(messageId)
  if (!pending) return
  sending.delete(messageId)
  void pending.lease.release()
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
