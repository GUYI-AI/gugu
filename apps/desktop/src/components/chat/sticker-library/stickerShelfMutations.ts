import { i18n } from '@/i18n'
import { notify } from '@/lib/notices'
import { prepareSticker, safeStickerName, StickerShelfError } from '@/lib/stickers/customStickerImage'
import { StickerLibraryError, stickerLibraryFault, type StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { reconcileStickerImport, removeSticker, stageStickerFile, stickerOwnerSignal, updateSticker, uploadStickerBatch, type StickerUpload } from '@/lib/stickers/stickerLibraryRepository'

const text = (key: string) => i18n.t(key, { ns: 'stickerLibrary' })
function restoredNotice(key: string, success: boolean) { notify({ title: text(key), tier: success ? 'success' : 'warning' }) }

export async function writeOneSticker(owner: string, sticker: StickerUpload, signal: AbortSignal) {
  const [receipt] = await uploadStickerBatch(owner, [sticker], signal).catch(async error => {
    if (stickerLibraryFault(error) !== 'uncertain') throw error
    const receipts = await reconcileStickerImport(owner, [sticker.id], signal)
    if (!receipts.length) throw error
    return receipts
  })
  if (!receipt) throw new StickerLibraryError('uncertain')
  return receipt
}

export async function savePickedSticker(owner: string, file: File) {
  const signal = stickerOwnerSignal(owner)
  try {
    const prepared = await prepareSticker(file)
    signal.throwIfAborted()
    const read = window.electronAPI?.recognizeStickerText
    // Bounded normalized pixels only. Browsers and unsupported hosts have no local vision provider.
    const words = read ? await read(new Uint8Array(await prepared.picture.arrayBuffer())).catch(() => null) : null
    signal.throwIfAborted()
    const label = words?.replace(/\s+/g, ' ').trim()
    const receipt = await writeOneSticker(owner, { ...prepared, name: label ? safeStickerName(label) : prepared.name,
      id: crypto.randomUUID(), tags: [], collectionId: null }, signal)
    const saved = receipt.status === 'imported'
    restoredNotice(saved ? 'saved' : receipt.status === 'duplicate' ? 'alreadySaved' : 'mutations.' + receipt.status, saved)
    return saved
  } catch (error) {
    if (signal.aborted) return false
    restoredNotice(error instanceof StickerShelfError ? 'statuses.' + error.code : 'faults.' + stickerLibraryFault(error), false)
    return false
  }
}

/** Undo restores this exact rendition, not a recompressed file, and never replaces another device's new copy. */
export async function deleteStickerWithUndo(owner: string, item: StickerLibraryItem, local: AbortSignal, onRestored: () => void) {
  // Capture only the selected private item and keep its small validated derivatives in this notice, never on disk.
  const picture = await stageStickerFile(owner, item.id, local)
  const result = await removeSticker(owner, item, local)
  if (result !== 'ok') return result
  let used = false
  const restore = async () => {
    try {
      const signal = stickerOwnerSignal(owner)
      const id = crypto.randomUUID()
      const receipt = await writeOneSticker(owner, { ...item, id, picture }, signal)
      if (receipt.status === 'imported') {
        if (item.favorite) await updateSticker(owner, { id, revision: 1 }, item, signal)
        restoredNotice('deleteUndone', true); onRestored()
      } else {
        const exists = receipt.status === 'duplicate'
        restoredNotice(exists ? 'alreadySaved' : 'mutations.' + receipt.status, exists)
        if (exists) onRestored()
      }
    } catch (error) { restoredNotice('faults.' + stickerLibraryFault(error), false) }
  }
  notify({ title: text('deleted'), tier: 'success', duration: 8000, action: { label: text('undo'), onClick: () => {
    if (!used) { used = true; void restore() }
  } } })
  return result
}
