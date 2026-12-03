export const FILE_CHUNK_BYTES = 512 * 1024

export interface FileRevision {
  source: 'local' | 'managed-object'
  item_id?: string
  version?: number
  chat_id?: string
  file_name: string
  content_type: string
  size_bytes: number
  sha256: string | null
  /** Only server-identified historical chat-media messages lack a stored digest. */
  legacy_object?: { bucket_id: 'chat-media'; object_name: string; message_id: string }
  width?: number | null
  height?: number | null
  /** An image's small copy, uploaded by its sender and kept in the cloud for as long as the version is. */
  preview?: FilePreview
  /** The device that keeps this version: the one that sent it. */
  host_device_id?: string
  host_project_id?: string
  host_account_id?: string
  /** That device's name and whether it is online now, as the backend resolved them (readers of other accounts included). */
  host_label?: string | null
  host_online?: boolean
  relative_path?: string
  temporary_transfer?: boolean
  /** Opaque content-change stamp for replacing the current version, exact to the microsecond (#1865). */
  updated_at?: string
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

function hasLegacyFileReference({ sha256, source, item_id, version, legacy_object: object }: FileRevision): boolean {
  return sha256 === null && source === 'managed-object' && !item_id && version == null && object?.bucket_id === 'chat-media' &&
    typeof object.object_name === 'string' && !!object.object_name && typeof object.message_id === 'string' && !!object.message_id
}

function requireLocalFileRevision({ item_id, version, host_device_id, host_project_id, host_account_id, relative_path }: FileRevision): void {
  if (!item_id || !Number.isSafeInteger(version) || version! < 1 || !host_device_id || !host_project_id || !host_account_id ||
    typeof relative_path !== 'string' || !relative_path || /(^\/|\/\/|\/$|:|\\|\p{Cc}|(^|\/)\.\.?($|\/))/u.test(relative_path)) throw new Error('Invalid local file revision')
}

export function requireFileRevision(revision: FileRevision): void {
  const { size_bytes, sha256, legacy_object, file_name, content_type, source } = revision
  requireFileRange(size_bytes, 0, 0)
  if ((!hasLegacyFileReference(revision) && (legacy_object || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256))) ||
    ![file_name, content_type].every(value => typeof value === 'string' && value.length > 0) ||
    !['local', 'managed-object'].includes(source)) throw new Error('Invalid file revision')
  if (revision.source === 'local') requireLocalFileRevision(revision)
}
