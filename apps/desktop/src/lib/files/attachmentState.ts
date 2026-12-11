import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { attachmentMetadata, sourceKeyOf } from '../attachmentBytes'
import { chatFileMetadata } from '../fileMetadataReplica'
import { replica } from '../replica'

/** Whether an attachment is still there (missing / expired / gone cards), and the file as it is now. Key: source key, source. */
export const attachmentState = replica({
  name: 'attachment-state',
  scope: 'account',
  toldBy: 'log',
  // A session's file is named by its content: answered here. Every other source is a cloud file.
  networkMode: (_sourceKey: string, source: AttachmentSource) => (source.kind === 'session-file' ? 'always' : 'online'),
  read: (_accountId, _sourceKey: string, source: AttachmentSource) => attachmentMetadata(source),
  keep: 5 * 60_000,
})

/**
 * These folder files' rows changed (`workspace_changed`: content and stamp moved, or a name): every card and link showing
 * one reads it again, by its item or by whatever source its last read named it under.
 */
export function refreshFolderFiles(itemIds: readonly string[]): Promise<void> {
  const changed = new Set(itemIds)
  const cards = new Set(itemIds.map((itemId) => sourceKeyOf({ kind: 'item', itemId })))
  for (const { args: [sourceKey], reading } of attachmentState.entries()) {
    if (reading.state !== 'value' || reading.value.status !== 'ready') continue
    const itemId = reading.value.revision.item_id
    if (itemId !== undefined && changed.has(itemId)) cards.add(sourceKey)
  }
  return Promise.all([...[...cards].map((sourceKey) => attachmentState.refresh(sourceKey)), ...itemIds.map((itemId) => chatFileMetadata.refresh(itemId))]).then(() => undefined)
}
