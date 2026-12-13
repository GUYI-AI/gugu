import { fileBlob, type FileRevision } from '@gugu/core/shared/fileResolver'
import { attachmentFileRef, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { resolveAttachment } from '@/lib/attachmentBytes'
import { freshFileMetadata } from '@/lib/fileAccess'
import { MAX_FILE_BYTES, StickerShelfError } from '@/lib/stickers/customStickerImage'
import { StickerLibraryError, stickerSourceIsEligible, type ChatStickerAnchor } from '@/lib/stickers/stickerLibraryModels'
import { stickerOwnerSignal } from '@/lib/stickers/stickerLibraryRepository'

type SourceStamp = { sha: string; bytes: number }
export type StickerMessageSource = { file: File; stamp: SourceStamp }

/** This action is a human download/copy into their own account, not an Agent file grant. */
function sourceStamp(revision: FileRevision, chatId: string, itemId: string): SourceStamp {
  if (!revision.sha256 || revision.source !== 'managed-object' || revision.chat_id !== chatId || revision.item_id !== itemId) throw new StickerLibraryError('sourceChanged')
  if (revision.size_bytes < 1 || revision.size_bytes > MAX_FILE_BYTES) throw new StickerShelfError('size')
  return { sha: revision.sha256, bytes: revision.size_bytes }
}

function matches(stamped: SourceStamp, next: SourceStamp) {
  return stamped.sha === next.sha && stamped.bytes === next.bytes
}

async function liveSource(owner: string, anchor: ChatStickerAnchor, meta: ParsedAttachment, local: AbortSignal) {
  const ref = attachmentFileRef(meta.source)
  if (!anchor.messageId || !anchor.chatId || !ref || !('item_id' in ref) || !stickerSourceIsEligible(meta)) {
    throw new StickerLibraryError('gone')
  }
  const signal = stickerOwnerSignal(owner, local)
  const message = freshFileMetadata({ message_id: anchor.messageId }, signal)
  const file = freshFileMetadata(ref, signal)
  const [authorizedMessage, authorizedFile] = await Promise.all([message, file])
  signal.throwIfAborted()
  if (authorizedMessage.status !== 'ready' || authorizedFile.status !== 'ready') throw new StickerLibraryError('sourceChanged')
  const stamp = sourceStamp(authorizedFile.revision, anchor.chatId, ref.item_id)
  if (!matches(stamp, sourceStamp(authorizedMessage.revision, anchor.chatId, ref.item_id))) throw new StickerLibraryError('sourceChanged')
  return { signal, stamp, itemId: ref.item_id }
}

export async function readStickerSource(owner: string, anchor: ChatStickerAnchor, meta: ParsedAttachment, local: AbortSignal): Promise<StickerMessageSource> {
  const { signal, stamp, itemId } = await liveSource(owner, anchor, meta, local)
  const file = await resolveAttachment(meta.source)
  if (file.status !== 'ready') throw new StickerLibraryError('sourceChanged')
  let handedOff = false
  try {
    signal.throwIfAborted()
    if (!matches(sourceStamp(file.revision, anchor.chatId, itemId), stamp)) throw new StickerLibraryError('sourceChanged')
    handedOff = true
    const blob = await fileBlob(file)
    signal.throwIfAborted()
    if (blob.size !== stamp.bytes) throw new StickerLibraryError('sourceChanged')
    return { file: new File([blob], file.revision.file_name ?? meta.fileName, { type: blob.type }), stamp }
  } finally {
    if (!handedOff) await file.dispose()
  }
}

/** Fresh server check immediately before an explicit upload; a revoked, moved or changed source fails closed. */
export async function recheckStickerSource(owner: string, anchor: ChatStickerAnchor, meta: ParsedAttachment, expected: SourceStamp, local: AbortSignal) {
  try {
    const { stamp } = await liveSource(owner, anchor, meta, local)
    if (!matches(expected, stamp)) throw new StickerLibraryError('sourceChanged')
  } catch {
    local.throwIfAborted()
    throw new StickerLibraryError('sourceChanged')
  }
}
