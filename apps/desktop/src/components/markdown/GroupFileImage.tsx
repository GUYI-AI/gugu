import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { GroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { useReplica } from '../../lib/replica'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { MediaAttachmentBubble } from '../chat/MediaAttachmentBubble'

/**
 * A group file written as an image in someone's words (`![…](gugu-file://<id>?v=<n>)`): drawn as the chat draws that
 * file sent as an attachment, read with the reader's own access (a file they cannot read says so, as an attachment
 * does). No `?v=` is the file as it is now. Until its record is read, the words as written.
 */
export function GroupFileImage({ link, alt, src, message }: { link: GroupFileLink; alt: string; src: string; message?: MessageItem }) {
  const reading = useReplica(chatFileMetadata, [link.itemId, link.version ?? null])
  const file = reading.state === 'value' ? reading.value : null
  const revision = file?.status === 'ready' ? file.revision : null
  const version = link.version ?? revision?.version
  if (!revision || version === undefined) return <>{`![${alt}](${src})`}</>
  const fileName = revision.file_name
  const meta = {
    kind: isRenderableImage(fileName, revision.content_type) ? 'image' as const : 'file' as const,
    fileName,
    mimeType: revision.content_type,
    sizeBytes: revision.size_bytes,
    source: { kind: 'item' as const, itemId: link.itemId, version },
    fileMetadata: file!,
    ...(revision.width && revision.height ? { imageDimensions: { width: revision.width, height: revision.height } } : {}),
  }
  return <MediaAttachmentBubble meta={meta} messageId={message?.id ?? ''} isMine={!!message?.is_mine} chatId={message?.chat_id} />
}
