// A file revision and its bytes: the checks every reader and the cipher share (fileResolver re-exports them).

export const FILE_CHUNK_BYTES = 512 * 1024
/** The project a device names for its own store, where it keeps the copies of what it sends (it has no root there). */
export const DEVICE_STORE = 'device-store'

export interface FileRevision {
  /**
   * `local`: kept on a device (`host_*`); `managed-object`: a stored object; `live-document`: a folder's text document,
   * which holds no object: its bytes are its live text, which file-download answers inline.
   */
  source: 'local' | 'managed-object' | 'live-document'
  item_id?: string
  chat_id?: string
  file_name: string
  content_type: string
  size_bytes: number
  sha256: string | null
  /** Only server-identified historical chat-media messages lack a stored digest. */
  legacy_object?: { bucket_id: 'chat-media'; object_name: string; message_id: string }
  width?: number | null
  height?: number | null
  /** An image's small copy, uploaded by its sender and kept in the cloud for as long as the file is. */
  preview?: FilePreview
  /** The device that keeps this file: the one that sent it. */
  host_device_id?: string
  /** Its project there, or DEVICE_STORE. */
  host_project_id?: string
  host_account_id?: string
  /**
   * The absolute root of that project on that device: the file is at `host_root/relative_path`. The server names it only
   * to the holder's own account; null in the device store, and where it is not known.
   */
  host_root?: string | null
  /** That device's name and whether it is online now, as the backend resolved them (readers of other accounts included). */
  host_label?: string | null
  host_online?: boolean
  relative_path?: string
  /**
   * For a folder file: the moment its content last changed, the stamp a writer names to replace it (gugu-dev#1865). An
   * opaque string, never a Date (it is exact to the microsecond).
   */
  updated_at?: string
  /** A folder file that refuses every change: fixed when it was made, never changed after. */
  read_only?: boolean
  /** Actual workspace metadata kept at publication in the existing local revision index. */
  workspace?: { path: string; parent_id: string | null; created_at: string | null; updated_at: string | null; created_by: string | null; source_message_ids: string[] }
}
export type FilePreview = { sha256: string; size_bytes: number; content_type: string }
/**
 * A file's sha256 is its uploader's claim (the server names the object after it and never hashes it). Bytes that do not
 * match the pinned sha are refused whole: nothing is delivered, saved or shown.
 */
export class FileIntegrityError extends Error {
  readonly code = 'integrity_failed'
  constructor(what = 'File') { super(`integrity_failed: ${what} SHA-256 mismatch`) }
}
export interface FileBytes {
  /** An authorized immutable snapshot with exact length; stored digests are verified when present. */
  readonly size: number
  read(offset: number, length: number): Promise<Uint8Array>
  dispose(): Promise<void>
  /** Bytes returned before the server acknowledged the read: this settles that acknowledgement. */
  readonly acknowledged?: Promise<void>
  /** The private file these bytes were read into, on this machine's disk (never handed out). */
  readonly path?: string
}

export function requireFileRange(size: number, offset: number, length: number): void {
  if (![size, offset, length].every(Number.isSafeInteger) || size < 0 || offset < 0 || length < 0 ||
    length > FILE_CHUNK_BYTES || offset > size || length > size - offset) throw new Error('Invalid file range')
}

function hasLegacyFileReference(revision: FileRevision): boolean {
  return revision.sha256 === null && revision.source === 'managed-object' && !revision.item_id &&
    revision.legacy_object?.bucket_id === 'chat-media' && typeof revision.legacy_object.object_name === 'string' && !!revision.legacy_object.object_name &&
    typeof revision.legacy_object.message_id === 'string' && !!revision.legacy_object.message_id
}

function requireLocalFileRevision(revision: FileRevision): void {
  if (!revision.item_id ||
    !revision.host_device_id || !revision.host_project_id || !revision.host_account_id || typeof revision.relative_path !== 'string' || !revision.relative_path ||
    /(^\/|\/\/|\/$|:|\\|\p{Cc}|(^|\/)\.\.?($|\/))/u.test(revision.relative_path) ||
    revision.host_root != null && (revision.host_project_id === DEVICE_STORE || typeof revision.host_root !== 'string' || !/^(\/|[A-Za-z]:[\\/])/.test(revision.host_root))) {
    throw new Error('Invalid local file revision')
  }
}

export function requireFileRevision(revision: FileRevision): void {
  requireFileRange(revision.size_bytes, 0, 0)
  const legacy = hasLegacyFileReference(revision)
  if (!(typeof revision.sha256 === 'string' && /^[0-9a-f]{64}$/.test(revision.sha256) || legacy) || revision.legacy_object && !legacy || typeof revision.file_name !== 'string' || !revision.file_name || typeof revision.content_type !== 'string' || !revision.content_type ||
    !['local', 'managed-object', 'live-document'].includes(revision.source) || revision.source === 'live-document' && !revision.item_id) throw new Error('Invalid file revision')
  if (revision.source === 'local') requireLocalFileRevision(revision)
}
