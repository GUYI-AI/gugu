import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { useReplica } from '../../lib/replica'

/**
 * An image message is about its file as it is now (a file card reads it so: attachmentState): a folder file written over
 * since it was sent is drawn as it is now, ❌ as its row names it (the revision it was sent with). Until the file's
 * metadata is read (one batched metadata read, refreshed when the folder file changes), what its row says.
 */
export function useImageFileNow(meta: ParsedAttachment, read: boolean): ParsedAttachment {
  const reading = useReplica(chatFileMetadata, meta.source.kind === 'item' ? [meta.source.itemId] : null, { read })
  const now = reading.state === 'value' && reading.value.status === 'ready' ? reading.value : undefined
  return now ? { ...meta, fileMetadata: now } : meta
}
