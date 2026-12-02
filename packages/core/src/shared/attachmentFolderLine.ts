import { attachmentEnvelope } from './ui/attachmentModels'
import { groupFileLink } from './ui/guguLink'

/**
 * What an agent reads about an attachment that is a file of its chat's folder — in a delivery from a group or a DM,
 * message_history, a session turn and message_download_file alike, one line from here. A message's attachment is the
 * version it carries: its link names that version (`?v=`), a read-only snapshot that can be read and sent again, never
 * written (owner 12-02 msg:37906b69). The file itself is its plain link, and a change goes back with the stamp it was read
 * at (`?stamp=`, gugu-dev#1865), so it becomes the file's next version and never a new copy.
 */
export function attachmentFolderLine(itemId: string, version?: number, stamp?: string): string {
  const link = groupFileLink(itemId)
  if (stamp) {
    const file = groupFileLink(itemId, { stamp })
    return `[Folder file ${link}, as it is now — give people ${link}; changed it: file_put {file: "${file}", file_path} makes your file its next version (message_send with the same file and file_path also posts it), never a new copy; refused if someone changed it since you read it]`
  }
  const snapshot = groupFileLink(itemId, { version })
  return `[Folder file ${snapshot} — the version this message carries, read-only; show it again: message_send {file: "${snapshot}"}; to change the file: message_download_file {file: "${link}"} gives it as it is now and the file link file_put takes for your next version, never a new copy]`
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
  // What was attached is that version: fetched so until a turn's attachment can be fetched by its turn, as a message's is.
  const where = local ?? { fetch: { file: groupFileLink(file.itemId, { version: file.version }) } }
  return `${head}${attachmentLocationLines({ itemId: file.itemId, version: file.version }, where)}`
}
