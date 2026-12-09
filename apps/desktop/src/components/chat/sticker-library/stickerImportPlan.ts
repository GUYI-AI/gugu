import { MAX_FILE_BYTES, prepareSticker, safeStickerName, StickerShelfError } from '@/lib/stickers/customStickerImage'
import { MAX_LIBRARY_FILES_PER_PICK, STICKER_RPC_BATCH, stickerLibraryFault, type StickerUploadResult } from '@/lib/stickers/stickerLibraryModels'
import { uploadStickerBatch, type StickerUpload } from '@/lib/stickers/stickerLibraryRepository'

const MAX_QUEUE_BYTES = 64 * 1024 * 1024
export type ImportStatus = 'queued' | 'working' | StickerUploadResult['status'] | 'format' | 'size' | 'pixels' | 'animated' | 'busy' | 'unknown' | 'notFound'
export type ImportRow = { id: string; file: File; name: string; tagInput: string; status: ImportStatus }
export type QueueLimit = 'maxQueue' | 'maxQueuedBytes'

export function addImportFiles(previous: ImportRow[], files: readonly File[]) {
  const added: ImportRow[] = []
  let size = previous.reduce((total, row) => total + Math.min(row.file.size, MAX_FILE_BYTES), 0)
  let limit: QueueLimit | undefined
  for (const file of files) {
    if (previous.length + added.length >= MAX_LIBRARY_FILES_PER_PICK) { limit = 'maxQueue'; break }
    const status = file.size > MAX_FILE_BYTES || file.size === 0 ? 'size' : 'queued'
    if (status === 'queued' && size + file.size > MAX_QUEUE_BYTES) { limit = 'maxQueuedBytes'; continue }
    added.push({ id: crypto.randomUUID(), file, name: safeStickerName(file.name.replace(/\.[^.]*$/, '')), tagInput: '', status })
    if (status === 'queued') size += file.size
  }
  return { rows: [...previous, ...added], limit }
}

type ImportHooks = {
  signal: AbortSignal
  beforeCommit?: (signal: AbortSignal) => Promise<void>
  prepareFields: (row: ImportRow) => Pick<StickerUpload, 'name' | 'tags' | 'collectionId'>
  report: (id: string, status: ImportStatus) => void
}

async function prepareBatch(batch: ImportRow[], { signal, report, prepareFields }: ImportHooks) {
  const prepared: StickerUpload[] = []
  for (const row of batch) {
    signal.throwIfAborted()
    report(row.id, 'working')
    try {
      const sticker = await prepareSticker(row.file)
      signal.throwIfAborted()
      prepared.push({ ...sticker, id: row.id, ...prepareFields(row) })
    } catch (error) {
      signal.throwIfAborted()
      report(row.id, error instanceof StickerShelfError ? error.code : 'invalid')
    }
  }
  return prepared
}

export async function executeImport(owner: string, pending: ImportRow[], hooks: ImportHooks) {
  for (let start = 0; start < pending.length; start += STICKER_RPC_BATCH) {
    const ready = await prepareBatch(pending.slice(start, start + STICKER_RPC_BATCH), hooks)
    if (!ready.length) continue
    try { await hooks.beforeCommit?.(hooks.signal) }
    catch (error) {
      hooks.signal.throwIfAborted()
      ready.forEach(row => hooks.report(row.id, 'queued'))
      throw error // no writable request has been started
    }
    try {
      const output = await uploadStickerBatch(owner, ready, hooks.signal)
      output.forEach(row => hooks.report(row.id, row.status))
    } catch (error) {
      hooks.signal.throwIfAborted()
      const fault = stickerLibraryFault(error)
      // Explicitly distinguish requests known not authorized/implemented from an ambiguous write.
      for (const row of ready) hooks.report(row.id, fault === 'revoked' || fault === 'requiresMigration' ? 'queued' : 'unknown')
      throw error // Later chunks are untouched. UI first offers a read-only status check.
    }
  }
}
