import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { attachmentMetadata } from './attachmentBytes'
import { replica } from './replica'

const KEEP_MS = 5 * 60_000

/**
 * Whether an attachment is still there (missing / expired / gone cards). Key: source key, source. Its bytes arriving or
 * being refused is pushed (`useAttachmentChange` refreshes the entry); a cloud copy expiring is not, so an answer is
 * trusted for as long as it is kept, and opening the file still asks the server.
 */
export const attachmentState = replica({
  name: 'attachment-state',
  scope: 'account',
  read: (_accountId, _sourceKey: string, source: AttachmentSource) => attachmentMetadata(source),
  fresh: KEEP_MS,
  keep: KEEP_MS,
})
