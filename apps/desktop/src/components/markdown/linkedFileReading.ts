import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { i18n } from '../../i18n'
import { fileMetadata } from '../../lib/fileAccess'

/**
 * What a link to a chat file says, as read by this account: the file's own name, or why it cannot be opened from here.
 * The chat's file pill (`LinkPill`'s FilePill) and the task transcript's (`onFileLinksShown`) read it the same way.
 */
export type LinkedFileReading = {
  name: string | null
  /** Why it cannot be opened from here; null when it can. */
  reason: string | null
}

const t = (key: string, options?: Record<string, unknown>) => i18n.t(`messaging:${key}`, options)

/** One answer of the file resolver (`failed`: the read itself failed, or failed again over a name read before). */
export function linkedFileReading(file: FileMetadata | null, failed: boolean): LinkedFileReading {
  const ready = file?.status === 'ready' ? file.revision : null
  // A failed read stays drawn greyed with the reason (❌ drawn as current). A linked file reads as gone both when it was
  // deleted and when it is in a chat this account is not in: one says both.
  const reason = failed ? t('attachmentView.fileUnavailable')
    : file && file.status !== 'ready' ? t(file.status === 'gone' ? 'linkPill.unavailable' : file.status === 'expired' ? 'attachmentView.fileExpired' : 'attachmentView.fileMissing')
      : ready?.source === 'local' && ready.host_online === false ? t('attachmentView.holderOffline', { machine: ready.host_label ?? t('attachmentView.holderMachine') }) : null
  return { name: ready?.file_name ?? null, reason }
}

/** What an unnamed link says when it cannot be read (a bare link has no words but itself, never shown as the id). */
export const unreadableFileLabel = () => t('linkPill.fileUnavailable')

const reading = new Map<string, Promise<LinkedFileReading | null>>()

/** The transcript's reading of a linked chat file, read once per link; null when it is not a chat file's link. */
export function readLinkedFile(href: string): Promise<{ name: string | null; unavailable: boolean; title: string; fallback: string } | null> {
  const link = parseGroupFileLink(href)
  if (!link) return Promise.resolve(null)
  let read = reading.get(link.itemId)
  if (!read) {
    // A failed read is not kept: the next paint asks again.
    read = fileMetadata(link.itemId).then(file => linkedFileReading(file, false), () => { reading.delete(link.itemId); return linkedFileReading(null, true) })
    reading.set(link.itemId, read)
  }
  return read.then(found => found && {
    name: found.name, unavailable: found.reason !== null, title: found.reason ?? found.name ?? '', fallback: unreadableFileLabel(),
  })
}
