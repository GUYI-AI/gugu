import { revisionSha, type FileMetadata } from '@gugu/core/shared/fileResolver'
import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { sourceKeyOf, videoPosterBytes } from '../../lib/attachmentBytes'
import { replica, useReplica, valueOf } from '../../lib/replica'
import { THUMB_GC_MS } from '../../lib/sentFileCopies'

/** The cover as an address an <img> draws at once: decoded here, so bytes that are no picture fail the read. */
async function drawable(cover: Blob): Promise<string> {
  const address = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(cover)
  })
  const image = new Image()
  image.src = address
  await image.decode()
  return address
}

const poster = replica({
  name: 'attachment-video-poster',
  scope: 'account',
  // A picture this device can draw from its own bytes is drawn whatever the network.
  networkMode: 'always',
  fresh: Infinity,
  keep: THUMB_GC_MS,
  read: async (_account, _source: string, _state: string | null, source: AttachmentSource, metadata: FileMetadata | null) => {
    const cover = await videoPosterBytes(source, metadata ?? undefined)
    return cover && drawable(cover)
  },
})

/**
 * The address of a video's cover, once it is a picture that can be drawn (`source` null: the message is not shown by one).
 * Until then, and for good where the read hangs, fails or gives no picture, undefined: the message stays a file card.
 */
export function useVideoCover(source: AttachmentSource | null, metadata: FileMetadata | undefined, near: boolean): string | undefined {
  const reading = useReplica(poster, source && near ? [sourceKeyOf(source), revisionSha(metadata) ?? metadata?.status ?? null, source, metadata ?? null] : null,
    // The same video under its next state (sent, then stored) keeps its picture while that one is read.
    { keepPrevious: true })
  return (source && valueOf(reading)) || undefined
}
