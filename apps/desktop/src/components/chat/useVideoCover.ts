import { revisionSha, type FileMetadata } from '@gugu/core/shared/fileResolver'
import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { sourceKeyOf, videoPosterBytes } from '../../lib/attachmentBytes'
import { replica, useReplica, valueOf } from '../../lib/replica'
import { THUMB_GC_MS } from '../../lib/sentFileCopies'

const poster = replica({
  name: 'attachment-video-poster',
  scope: 'account',
  // A picture this device can draw from its own bytes is drawn whatever the network.
  networkMode: 'always',
  fresh: Infinity,
  keep: THUMB_GC_MS,
  read: (_account, _source: string, _state: string | null, source: AttachmentSource, metadata: FileMetadata | null) =>
    videoPosterBytes(source, metadata ?? undefined),
})

/**
 * The cover of a video shown by its picture (`source` null: this message is not one). Null: it is not shown as a video,
 * because no cover can be read for it. `blob` comes when the read lands.
 */
export function useVideoCover(source: AttachmentSource | null, metadata: FileMetadata | undefined, near: boolean): { blob: Blob | undefined } | null {
  const reading = useReplica(poster, source && near ? [sourceKeyOf(source), revisionSha(metadata) ?? metadata?.status ?? null, source, metadata ?? null] : null)
  const none = reading.state === 'error' || reading.state === 'value' && !reading.value
  return source && !none ? { blob: valueOf(reading) ?? undefined } : null
}
