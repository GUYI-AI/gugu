import { useCallback, useEffect, type SetStateAction } from 'react'
import { compressImage } from '@/lib/files/compressImage'
import { sniffFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { compressVideo } from '@/lib/files/video'
import { rendererLogger } from '@/lib/log'
import type { DraftAttachment, DraftPhoto } from '@/store/chatContext'

/**
 * The smaller copy of what the album or camera gave, a photo or a video. Its type is decided first, from its name and
 * bytes (an album may name none), and only a known picture may go as it is when it cannot be made smaller: anything else
 * is converted or its send fails, so no video goes as picked, its location with it.
 */
async function smallerCopy(original: File): Promise<File> {
  const video = !(await sniffFileMimeType(original)).startsWith('image/')
  return (video ? compressVideo(original) : compressImage(original)).catch((error: unknown) => {
    rendererLogger('chat/send').warn({ error: String(error) }, video ? 'video compression failed' : 'photo compression failed; it goes as it is')
    if (video) throw error
    return original
  })
}

/** A picked photo or video, its smaller copy being made from now on. */
export const draftPhoto = (original: File, asOriginal = false): DraftPhoto => {
  const compressing = smallerCopy(original)
  // A failure is the send's to report (copiesToCome).
  compressing.catch(() => undefined)
  return { original, asOriginal, compressing }
}

/** The attachment with this photo's current version as its file; a photo that has no smaller copy is an ordinary file. */
function withPhoto(item: DraftAttachment, photo: DraftPhoto): DraftAttachment {
  if (photo.compressed === photo.original) return { ...item, photo: undefined, file: photo.original }
  return { ...item, photo, file: photo.asOriginal ? photo.original : photo.compressed ?? photo.original }
}

/** A draft may be sent before its photos have their smaller copies: those that go compressed, each with its copy to come. */
export function copiesToCome(attachments: readonly DraftAttachment[]): { smaller?: Map<File, () => Promise<File>> } {
  const smaller = new Map<File, () => Promise<File>>()
  for (const { file, photo } of attachments) {
    if (!photo || photo.asOriginal || photo.compressed) continue
    // The copy already being made, then a new one for each send tried again after it failed.
    let made: Promise<File> | undefined = photo.compressing
    smaller.set(file, () => {
      const copy = made ?? smallerCopy(photo.original)
      made = undefined
      return copy
    })
  }
  return smaller.size ? { smaller } : {}
}

/**
 * Each photo goes compressed unless this one is set to Original. The choice and the copy being made are the draft's own
 * (`DraftAttachment.photo`), so both outlast closing the photo, leaving the chat and coming back to it.
 */
export function useDraftPhotos(attachments: readonly DraftAttachment[], setAttachments: (update: SetStateAction<DraftAttachment[]>) => void) {
  const update = useCallback((id: string, change: (photo: DraftPhoto) => DraftPhoto) => setAttachments(pending => pending.map(item =>
    item.id === id && item.photo ? withPhoto(item, change(item.photo)) : item)), [setAttachments])
  useEffect(() => {
    let shown = true
    for (const { id, photo } of attachments) {
      if (photo && !photo.compressed) void photo.compressing.then(compressed => {
        if (shown) update(id, current => current.compressing === photo.compressing ? { ...current, compressed } : current)
      }, () => undefined)
    }
    return () => { shown = false }
  }, [attachments, update])
  return useCallback((id: string, asOriginal: boolean) => update(id, photo => ({ ...photo, asOriginal })), [update])
}
