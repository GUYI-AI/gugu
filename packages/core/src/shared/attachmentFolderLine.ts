import { attachmentEnvelope } from './ui/attachmentModels'
import { groupFileLink } from './ui/guguLink'

/**
 * What a read-only folder file asks of an agent that wants to change it: nobody writes it, so a change is made on a
 * writable copy — the agent's own new file, which file_put makes without `file`. One wording for the download receipt and
 * the server's refusal of a write.
 */
export const READ_ONLY_FILE_HOW_TO_CHANGE = 'it is read-only: nobody can change it. To work on it, download it (download_file), then file_put your copy as a new file (no file argument) and change that one'

/**
 * What an agent reads about an attachment that is a file of its chat's folder — in a delivery, message_history and
 * download_file alike: which file it is, the link to give people (the file as it is now), and how to send a changed one,
 * so a change replaces that file and never makes a new copy. A change starts from the file as it is now, whose file link
 * carries the stamp file_put hands back (gugu-dev#1865). A read-only file says so, and how to make a writable copy.
 */
export function attachmentFolderLine(itemId: string, read?: { stamp?: string; readOnly?: boolean }): string {
  const link = groupFileLink(itemId)
  if (read?.readOnly) return `[Folder file ${link}, read-only — give people ${link}; ${READ_ONLY_FILE_HOW_TO_CHANGE}]`
  if (read?.stamp) {
    const file = groupFileLink(itemId, { stamp: read.stamp })
    return `[Folder file ${link}, as it is now — give people ${link}; changed it: file_put {file: "${file}", file_path} replaces the file with yours (message_send with the same file and file_path also posts it), never a new copy; refused if someone changed it since you read it]`
  }
  return `[Folder file ${link} — show it again: message_send {file: "${link}"}; to change the file: download_file {file: "${link}"} gives it as it is now and the file link file_put takes to replace it, never a new copy]`
}

/**
 * Where an attachment's bytes are, for its agent: already on this computer (a path), to be fetched (download_file's one
 * argument: the folder file's link, or the message's link for bytes kept outside the folder, as a whisper's), or deleted.
 */
export type AttachmentWhere = { localPath: string; readOnly?: boolean } | { fetch: string } | 'gone'

/** What a shared read-only copy (this machine's file store) asks of whoever holds its path. */
export const SHARED_READ_ONLY_COPY = 'shared read-only copy: to change it, copy it to a file of your own; do not change its permissions'

/**
 * The lines after an attachment's head: the folder file, then where its bytes are. One format for an attachment message
 * delivered from a chat and a task turn's attachment (P3): an agent cannot tell which door a file came through.
 * `where` null: nothing to say (an old URL attachment, whose body carries its link).
 */
export function attachmentLocationLines(itemId: string | null, where: AttachmentWhere | null): string {
  const folder = itemId ? `\n${attachmentFolderLine(itemId)}` : ''
  if (!where) return folder
  if (where === 'gone') return `${folder}\n[Deleted: there are no bytes to fetch]`
  if ('localPath' in where) return `${folder}\n[File at local path: ${where.localPath}${where.readOnly ? ` (${SHARED_READ_ONLY_COPY})` : ''}]`
  return `${folder}\n[Not on this computer. To read or change it: download_file {file: "${where.fetch}"}]`
}

/**
 * A task turn's attachment as its agent reads it (P3) — head, folder file, and its local path or how to fetch it, as a
 * delivered attachment reads.
 */
export function turnAttachmentText(file: { itemId: string; name: string; mimeType: string; sizeBytes: number }, local: { localPath: string; readOnly?: boolean } | null): string {
  const head = file.mimeType.startsWith('image/') ? `[Image attached: ${file.name}]` : attachmentEnvelope(file.name, file.sizeBytes, file.mimeType)
  return `${head}${attachmentLocationLines(file.itemId, local ?? { fetch: groupFileLink(file.itemId) })}`
}
