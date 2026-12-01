import { attachmentEnvelope } from './ui/attachmentModels'
import { groupFileLink } from './ui/guguLink'

/**
 * What an agent reads about an attachment that is a file of its chat's folder — in a delivery, message_history and
 * message_download_file alike: which file it is, and how to send it again or send a changed one, so a change becomes that
 * file's next version and never a new copy. With a version it is that snapshot (a message's attachment stays what was
 * sent); a change starts from the file as it is now, whose link carries the stamp file_put hands back (gugu-dev#1865).
 * With a stamp it is the file as it was just read: its link is the one a change goes back with.
 */
export function attachmentFolderLine(itemId: string, version?: number, stamp?: string): string {
  if (stamp) {
    const file = groupFileLink(itemId, { stamp })
    return `[Folder file ${file}, as it is now — changed it: file_put {file: "${file}", file_path} makes your file its next version (message_send with the same file and file_path also posts it), never a new copy; refused if someone changed it since you read it]`
  }
  const file = groupFileLink(itemId, { version })
  const now = groupFileLink(itemId)
  return `[Folder file ${file} — show it again: message_send {file: "${file}"}; to change the file: message_download_file {file: "${now}"} gives it as it is now and the link file_put takes for your next version, never a new copy]`
}

/**
 * Where an attachment's bytes are, for its agent: already on this computer (a path), to be fetched (the exact
 * message_download_file arguments that fetch it), or deleted.
 */
export type AttachmentWhere = { localPath: string; readOnly?: boolean } | { fetch: { source_message_id: string } | { file: string } } | 'gone'

/** What a shared read-only copy (this machine's file store) asks of whoever holds its path. */
export const SHARED_READ_ONLY_COPY = 'shared read-only copy: to change it, copy it to a file of your own; do not change its permissions'

/**
 * The lines after an attachment's head: the folder file, then where its bytes are. One format for an attachment message
 * delivered from a chat and a task turn's attachment (P3): an agent cannot tell which door a file came through.
 * `where` null: nothing to say (an old URL attachment, whose body carries its link).
 */
export function attachmentLocationLines(item: { itemId: string; version: number } | null, where: AttachmentWhere | null): string {
  const folder = item ? `\n${attachmentFolderLine(item.itemId, item.version)}` : ''
  if (!where) return folder
  if (where === 'gone') return `${folder}\n[Deleted: there are no bytes to fetch]`
  if ('localPath' in where) return `${folder}\n[File at local path: ${where.localPath}${where.readOnly ? ` (${SHARED_READ_ONLY_COPY})` : ''}]`
  const [[key, value]] = Object.entries(where.fetch)
  return `${folder}\n[Not on this computer. To read or change it: message_download_file {${key}: "${value}"}]`
}

/**
 * A task turn's attachment as its agent reads it (P3) — head, folder file, and its local path or how to fetch it, as a
 * delivered attachment reads.
 */
export function turnAttachmentText(file: { itemId: string; version: number; name: string; mimeType: string; sizeBytes: number }, local: { localPath: string; readOnly?: boolean } | null): string {
  const head = file.mimeType.startsWith('image/') ? `[Image attached: ${file.name}]` : attachmentEnvelope(file.name, file.sizeBytes, file.mimeType)
  const where = local ?? { fetch: { file: groupFileLink(file.itemId, { version: file.version }) } }
  return `${head}${attachmentLocationLines({ itemId: file.itemId, version: file.version }, where)}`
}
