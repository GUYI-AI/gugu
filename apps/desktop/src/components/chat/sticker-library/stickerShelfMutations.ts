import { cancelStickerDescription, describeStickerBatch, type DescribedSticker } from '@/lib/stickers/stickerImageDescription'
import { i18n } from '@/i18n'
import { notify } from '@/lib/notices'
import { prepareSticker, safeStickerName, StickerShelfError } from '@/lib/stickers/customStickerImage'
import { MAX_LIBRARY_FILES_PER_PICK, stickerLibraryFault, type StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { readStickerUndoCopy, removeSticker, stickerOwnerSignal, updateSticker, writeOneSticker, type StickerUpload } from '@/lib/stickers/stickerLibraryRepository'

const text = (key: string) => i18n.t(key, { ns: 'stickerLibrary' })
function restoredNotice(key: string, success: boolean) { notify({ title: text(key), tier: success ? 'success' : 'warning' }) }

// Scoped to the sign-in generation, not a shelf mount: closing the picker must not drop queued files.
const importQueues = new WeakMap<AbortSignal, Promise<number>>()
export async function enqueuePickedStickers(owner: string, files: readonly File[], onSaved: () => void) {
  const generation = stickerOwnerSignal(owner)
  const previous = importQueues.get(generation)
  const pending = (previous?.catch(() => 0) ?? Promise.resolve()).then(() =>
    generation.aborted ? 0 : savePickedStickers(owner, files, generation, onSaved))
  importQueues.set(generation, pending)
  try { return await pending }
  finally { if (importQueues.get(generation) === pending) importQueues.delete(generation) }
}

export async function savePickedStickers(owner: string, files: readonly File[], local?: AbortSignal, onSaved = () => {}) {
  const signal = stickerOwnerSignal(owner, local)
  const saved: DescribedSticker[] = []
  let duplicates = 0, failed = Math.max(0, files.length - MAX_LIBRARY_FILES_PER_PICK)
  const reasons = new Set<string>(failed ? [text('batchLimit')] : [])
  for (const file of files.slice(0, MAX_LIBRARY_FILES_PER_PICK)) {
    if (signal.aborted) break
    try {
      // Serial decoding keeps the existing bounded decoder queue available to the composer.
      const prepared = await prepareSticker(file)
      signal.throwIfAborted()
      const read = window.electronAPI?.recognizeStickerText
      const words = read ? await read(new Uint8Array(await prepared.picture.arrayBuffer())).catch(() => null) : null
      signal.throwIfAborted()
      const label = words?.replace(/\s+/g, ' ').trim()
      const receipt = await writeOneSticker(owner, { ...prepared, name: label ? safeStickerName(label) : prepared.name,
        id: crypto.randomUUID(), tags: [], collectionId: null }, signal)
      if (receipt.status === 'imported') { saved.push({ id: receipt.id, revision: 1, picture: prepared.picture }); onSaved() }
      else if (receipt.status === 'duplicate') duplicates++
      else { failed++; reasons.add(text('mutations.' + receipt.status)) }
    } catch (error) {
      if (signal.aborted) break
      failed++
      reasons.add(text(error instanceof StickerShelfError ? 'statuses.' + error.code : 'faults.' + stickerLibraryFault(error)))
    }
  }
  // An old account's notice/undo must never surface in a newly signed-in account.
  if (signal.aborted) return saved.length
  const countText = (key: string, count: number) => i18n.t(key, { ns: 'stickerLibrary', count })
  const summary = [
    saved.length ? countText('batchSaved', saved.length) : '',
    duplicates ? countText('batchDuplicate', duplicates) : '',
    failed ? countText('batchFailed', failed) : '',
  ].filter(Boolean).join(text('batchSeparator'))
  if (!summary) return 0
  void describeStickerBatch(owner, saved, stickerOwnerSignal(owner), onSaved)
  let used = false
  notify({ title: summary + (reasons.size ? ' ' + [...reasons].join(' ') : ''), tier: failed ? 'warning' : 'success', duration: 8000,
    ...(saved.length ? { action: { label: text('undo'), onClick: () => {
      if (used || signal.aborted) return
      used = true
      // Stop every pending description now, before an earlier item waits for a write or delete.
      const cancelled = saved.map(item => ({ item, write: cancelStickerDescription(item) }))
      void (async () => {
        let issue: string | undefined
        for (const { item, write } of cancelled) {
          if (signal.aborted) return
          try {
            await write
            const result = await removeSticker(owner, item, signal)
            if (result === 'ok' && !signal.aborted) onSaved()
            else issue ??= 'mutations.' + result
          } catch (error) { issue ??= 'faults.' + stickerLibraryFault(error) }
        }
        if (!signal.aborted) restoredNotice(issue ?? 'undone', !issue)
      })()
    } } } : {}) })
  return saved.length
}

/** The unchanged rendition lives only with this transient notice; undo makes a new row. */
export async function deleteStickerWithUndo(owner: string, item: StickerLibraryItem, local: AbortSignal, onRestored: () => void) {
  const generation = stickerOwnerSignal(owner)
  const signal = stickerOwnerSignal(owner, local)
  const { picture, metadata } = await readStickerUndoCopy(owner, item.id, signal)
  const result = await removeSticker(owner, item, signal)
  if (result !== 'ok' || generation.aborted) return result
  let pending: (Omit<StickerUpload, 'id'> & { favorite: boolean }) | undefined = {
    picture, thumbnail: item.thumbnail, name: item.name, tags: item.tags, collectionId: item.collectionId, favorite: item.favorite,
    ...(metadata ? { metadata } : {}),
  }
  const release = () => { pending = undefined; generation.removeEventListener('abort', release) }
  generation.addEventListener('abort', release, { once: true })
  const restore = async () => {
    const copy = pending
    release()
    if (!copy || generation.aborted) return
    try {
      const id = crypto.randomUUID()
      const receipt = await writeOneSticker(owner, { ...copy, id }, generation)
      if (generation.aborted) return
      if (receipt.status === 'imported') {
        try {
          const favorite = copy.favorite ? await updateSticker(owner, { id, revision: 1 }, copy, generation) : 'ok'
          if (!generation.aborted) restoredNotice(favorite === 'ok' ? 'deleteUndone' : 'mutations.' + favorite, favorite === 'ok')
        } finally { if (!generation.aborted) onRestored() }
      } else {
        const exists = receipt.status === 'duplicate'
        restoredNotice(exists ? 'alreadySaved' : 'mutations.' + receipt.status, exists)
        if (exists) onRestored()
      }
    } catch (error) { if (!generation.aborted) restoredNotice('faults.' + stickerLibraryFault(error), false) }
  }
  notify({ title: text('deleted'), tier: 'success', duration: 8000, onDismiss: release, onAutoClose: release,
    action: { label: text('undo'), onClick: () => { void restore() } } })
  return result
}
