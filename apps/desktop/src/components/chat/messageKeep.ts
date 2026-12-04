import type { TFunction } from 'i18next'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { markFileStorage } from '../../lib/fileStorage'
import { messageForUser } from '../../lib/userFacingError'
import type { ToastContextValue } from '../toastContext'

/**
 * A file with no cloud copy whose keep could change: a text document (its content is its live text) or a file kept on a
 * device (its bytes stay there). Only a file whose metadata is read says so; anything else is treated as a cloud copy.
 */
export function hasNoCloudCopy(metadata: FileMetadata | null | undefined): boolean {
  return metadata?.status === 'ready' && (metadata.revision.source === 'live-document' || !!metadata.revision.host_device_id)
}

/**
 * 消息菜单的「设为临时 / 一直保留」:自己发的、还在的附件,它在云端那份留多久,和发送时 agent 填的是同一个标记。
 * 别人的、没有附件的、已经没了的 → undefined,菜单里就没有这两项。
 * Nor for a file with no cloud copy (hasNoCloudCopy): the menu does not offer what the server cannot do.
 */
export function keepAction(message: { id: string; mine: boolean; live: boolean; file_metadata?: FileMetadata | null }, close: () => void, toast: ToastContextValue['toast'], t: TFunction) {
  if (!message.mine || !message.live || hasNoCloudCopy(message.file_metadata)) return undefined
  return (keep: 'temporary' | 'permanent') => {
    close()
    void markFileStorage([{ message_id: message.id }], keep)
      .then(() => toast(t(keep === 'temporary' ? 'message.actions.keptTemporary' : 'message.actions.keptPermanent'), 'success'))
      .catch((error) => toast(t('message.actions.keepFailed'), 'error', messageForUser(error)))
  }
}
