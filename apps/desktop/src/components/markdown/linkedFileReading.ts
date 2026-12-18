import type { FileReading } from '@gugu/session-chat-ui'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { i18n } from '../../i18n'

const t = (key: string, options?: Record<string, unknown>) => i18n.t(`messaging:${key}`, options)

/**
 * What a link to a chat file says, as this account reads it (one answer of `chatFileMetadata`): the file's own name, or
 * why it cannot be opened from here. The chat's file pill (`LinkPill`'s FilePill) and the task transcript's pill
 * (`onFileLinksShown`) read it the same way. `failed`: the read itself failed, or failed again over a name read before.
 */
export function linkedFileReading(file: FileMetadata | null, failed: boolean): FileReading {
  const ready = file?.status === 'ready' ? file.revision : null
  // A failed read stays drawn greyed with the reason (❌ drawn as current). A linked file reads as gone both when it was
  // deleted and when it is in a chat this account is not in: one says both.
  const reason = failed ? t('attachmentView.fileUnavailable')
    : file && file.status !== 'ready' ? t(file.status === 'gone' ? 'linkPill.unavailable' : file.status === 'denied' ? 'attachmentView.fileNoAccess' : file.status === 'expired' ? 'attachmentView.fileExpired' : 'attachmentView.fileMissing')
      : ready?.source === 'local' && ready.host_online === false ? t('attachmentView.holderOffline', { machine: ready.host_label ?? t('attachmentView.holderMachine') }) : null
  return { name: ready?.file_name ?? null, reason }
}

/** What an unnamed link says when it cannot be read (a bare link has no words but itself, never shown as the id). */
export const unreadableFileLabel = () => t('linkPill.fileUnavailable')
