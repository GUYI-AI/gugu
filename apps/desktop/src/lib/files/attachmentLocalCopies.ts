// This machine's bytes of an attachment, by sha256: read with no signing and no download, and kept by a device with no main
// process when it sends a file. Apart from the readers (attachmentBytes) so the upload queue and the send flow reach it
// without loading them.
import { attachmentSha256 as blobSha256 } from '@gugu/core/cloud/attachmentsApi'
import { attachmentCache, attachmentCacheOrigin, fileReader, mainKeepsFiles, nativeLocalBytes, putAttachment } from '../fileAccess'

export const fullKey = (accountId: string, sha: string) => `${attachmentCacheOrigin}/account/${encodeURIComponent(accountId)}/sha256/${sha}`

/**
 * This machine's bytes of a sha, for a reader that holds no revision: on the desktop main's (`nativeLocalBytes`, the same
 * read as the resolver's `here`); where there is no main process, what the page kept of bytes it read over the network.
 * Never signs or downloads; ACL is checked by the caller.
 */
export async function localAttachmentCopy(sha256: string | null, contentType = ''): Promise<Blob | null> {
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) return null
  const native = await nativeLocalBytes(sha256, contentType)
  if (native) try { return await native.blob() } finally { await native.release() }
  return keptAttachmentCopy(sha256, contentType)
}

/** Whether this machine has a sha's bytes, without reading them. */
export async function hasLocalAttachmentCopy(sha256: string | null, contentType = ''): Promise<boolean> {
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) return false
  const native = await nativeLocalBytes(sha256, contentType)
  if (native) { await native.release(); return true }
  return !mainKeepsFiles && !!await (await attachmentCache()).match(fullKey(fileReader().accountId, sha256))
}

/** The same bytes as an address a `<video>` reads in ranges: main's own, or a URL of what this renderer kept. */
export async function localAttachmentUrl(sha256: string | null, contentType = ''): Promise<{ url: string; release(): Promise<void> } | null> {
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) return null
  const native = await nativeLocalBytes(sha256, contentType)
  if (native) return native
  const kept = await keptAttachmentCopy(sha256, contentType)
  if (!kept) return null
  const url = URL.createObjectURL(kept)
  return { url, release: async () => URL.revokeObjectURL(url) }
}

/** Where there is no main process, the page's own kept copy, checked against the sha. On the desktop main keeps every copy. */
export async function keptAttachmentCopy(sha256: string, contentType: string): Promise<Blob | null> {
  if (mainKeepsFiles) return null
  const hit = await (await attachmentCache()).match(fullKey(fileReader().accountId, sha256))
  if (!hit) return null
  const blob = await hit.blob()
  return await blobSha256(blob) === sha256 ? blob.slice(0, blob.size, contentType || blob.type) : null
}

/** Where there is no main process (the phone, the web), the bytes a device sends are kept here, read back by localAttachmentCopy. */
export async function keepSentAttachment(file: Blob, sha256?: string): Promise<void> {
  await putAttachment(fullKey(fileReader().accountId, sha256 ?? await blobSha256(file)), file)
}
