import { useCallback, useEffect, type SetStateAction } from 'react'
import { compressImage } from '@/lib/files/compressImage'
import { resolveFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { compressVideo } from '@/lib/files/video'
import { rendererLogger } from '@/lib/log'
import type { DraftAttachment, DraftPhoto } from '@/store/chatContext'

/**
 * The smaller copy of what the album or camera gave. A photo that cannot be made smaller goes as it is; a video that
 * cannot be converted does not go compressed: its send fails.
 */
function smallerCopy(original: File): Promise<File> {
  // By name too: an album may name no type, and a video taken for a photo would go as it is, its location with it.
  const video = resolveFileMimeType(original).startsWith('video/')
  const copy = video ? compressVideo(original) : compressImage(original)
  return copy.catch((error: unknown) => {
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
