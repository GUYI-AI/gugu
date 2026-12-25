import { useCallback, useEffect, type SetStateAction } from 'react'
import { compressImage } from '@/lib/files/compressImage'
import { rendererLogger } from '@/lib/log'
import type { DraftAttachment, DraftPhoto } from '@/store/chatContext'
import type { PendingAttachment } from './useChatDraft'

/** A picked photo, its smaller copy being made from now on. */
export const draftPhoto = (original: File, asOriginal = false): DraftPhoto => ({ original, asOriginal,
  compressing: compressImage(original).catch((error: unknown) => {
    rendererLogger('chat/send').warn({ error: String(error) }, 'photo compression failed; it goes as it is')
    return original
  }) })

/** The attachment with this photo's current version as its file; a photo that has no smaller copy is an ordinary file. */
function withPhoto(item: PendingAttachment, photo: DraftPhoto): PendingAttachment {
  if (photo.compressed === photo.original) return { ...item, photo: undefined, file: photo.original }
  return { ...item, photo, file: photo.asOriginal ? photo.original : photo.compressed ?? photo.original }
}

/** A draft may be sent before its photos have their smaller copies: those that go compressed, each with its copy to come. */
export function copiesToCome(attachments: readonly DraftAttachment[]): { smaller?: Map<File, Promise<File>> } {
  const smaller = new Map<File, Promise<File>>()
  for (const { file, photo } of attachments) if (photo && !photo.asOriginal && !photo.compressed) smaller.set(file, photo.compressing)
  return smaller.size ? { smaller } : {}
}

/**
 * Each photo goes compressed unless this one is set to Original. The choice and the copy being made are the draft's own
 * (`DraftAttachment.photo`), so both outlast closing the photo, leaving the chat and coming back to it.
 */
export function useDraftPhotos(attachments: readonly PendingAttachment[], setAttachments: (update: SetStateAction<PendingAttachment[]>) => void) {
  const update = useCallback((id: string, change: (photo: DraftPhoto) => DraftPhoto) => setAttachments(pending => pending.map(item =>
    item.id === id && item.photo ? withPhoto(item, change(item.photo)) : item)), [setAttachments])
  useEffect(() => {
    let shown = true
    for (const { id, photo } of attachments) {
      if (photo && !photo.compressed) void photo.compressing.then(compressed => {
        if (shown) update(id, current => current.compressing === photo.compressing ? { ...current, compressed } : current)
      })
    }
    return () => { shown = false }
  }, [attachments, update])
  return useCallback((id: string, asOriginal: boolean) => update(id, photo => ({ ...photo, asOriginal })), [update])
}
