import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { i18n } from '@/i18n'
import { notify } from '@/lib/notices'
import { prepareSticker, StickerShelfError } from '@/lib/stickers/customStickerImage'
import { stickerLibraryFault, type ChatStickerAnchor } from '@/lib/stickers/stickerLibraryModels'
import { reconcileStickerImport, removeSticker, stickerOverview, stickerOwnerSignal, uploadStickerBatch } from '@/lib/stickers/stickerLibraryRepository'
import { readStickerSource, recheckStickerSource } from '@/lib/stickers/stickerSourceRepository'
import './stickerLibraryCatalog'

const words = (key: string) => i18n.t(key, { ns: 'stickerLibrary' })
const pending = new Set<string>()

/** This is a copy, not a grant. Re-authorize both references after normalizing the source and before publishing. */
export async function saveMessageSticker(owner: string, anchor: ChatStickerAnchor, media: ParsedAttachment) {
  const key = JSON.stringify([owner, anchor.chatId, anchor.messageId])
  if (pending.has(key)) return
  pending.add(key)
  try {
    const signal = stickerOwnerSignal(owner)
    await stickerOverview(owner, signal)
    const { stamp, file } = await readStickerSource(owner, anchor, media, signal)
    const prepared = await prepareSticker(file)
    await recheckStickerSource(owner, anchor, media, stamp, signal)
    const id = crypto.randomUUID()
    const [receipt] = await uploadStickerBatch(owner, [{ ...prepared, id, tags: [], collectionId: null }], signal)
      .catch(async error => {
        if (stickerLibraryFault(error) !== 'uncertain') throw error
        const recovered = await reconcileStickerImport(owner, [id], signal)
        if (!recovered.length) throw error
        return recovered
      })
    signal.throwIfAborted()
    if (receipt?.status !== 'imported') {
      notify({ title: words(receipt?.status === 'duplicate' ? 'alreadySaved' : receipt?.status === 'full' ? 'mutations.full' : 'mutations.invalid'), tier: 'info' })
      return
    }
    notify({ title: words('saved'), tier: 'success', duration: 10000,
      action: { label: words('undo'), onClick: () => {
        // Only remove this operation’s insertion. Leave pre-existing duplicates and later edits alone.
        void removeSticker(owner, { id, revision: 1 }, signal).then(result => {
          if (!signal.aborted) notify({ title: words(result === 'ok' ? 'undone' : 'mutations.' + result), tier: result === 'ok' ? 'success' : 'warning' })
        }).catch(error => { if (!signal.aborted) notify({ title: words('faults.' + stickerLibraryFault(error)), tier: 'error' }) })
      } } })
  } catch (error) {
    notify({ title: words(error instanceof StickerShelfError ? 'statuses.' + error.code : 'faults.' + stickerLibraryFault(error)), tier: 'error' })
  } finally { pending.delete(key) }
}
