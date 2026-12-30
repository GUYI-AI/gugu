import { useCallback, useRef, type RefObject } from 'react'
import { inferAttachmentKind } from '@gugu/core/shared/ui/attachmentModels'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import ComposerExpressionPicker from './ComposerExpressionPicker'
import { recentPhotoOf, rememberRecentPhoto } from './recentPhotoOfFile'
import { usePhoneComposerTray } from './usePhoneComposerTray'

/**
 * An agent's phone composer (a session, or the new-agent page) takes the chat's one tray: emoji go into the draft,
 * picked files go to the host's own attachment entry. A sticker or a favorite is a picked file too: it goes into the
 * draft and leaves with the message, where a conversation would send it at once. The host gives the files its draft
 * holds now, and whether the draft takes files at all.
 */
export function useSessionPhoneTray({ mobile, enabled, shown, session, editor, fileInput, addFiles, draft, attachable = true }: {
  mobile: boolean; enabled: boolean; shown: boolean; session: string; attachable?: boolean
  editor: RefObject<PromptEditorRef | null>
  fileInput: RefObject<HTMLInputElement | null>
  addFiles: (files: File[]) => void
  draft: { files: readonly File[]; remove: (file: File) => void }
}) {
  const accountId = useSessionInputAccount()
  const input = useRef<HTMLElement | null>(null)
  const inputRef = useCallback((element: HTMLElement | null) => { input.current = element }, [])
  const tray = usePhoneComposerTray({ mobile, enabled, animated: shown, scope: JSON.stringify([accountId, session]), input, fileInput,
    // Files go to the draft as they were picked, so no video: a recording would leave with its place and other tags.
    videos: false,
    onPhotos: (picked, recentPhotoId) => {
      // The picker is asked for pictures only; what it hands back is held to that too.
      const files = picked.filter(file => inferAttachmentKind(file) === 'image')
      addFiles(files)
      if (recentPhotoId && files[0]) rememberRecentPhoto(files[0], recentPhotoId)
    } })
  const toDraft = async (read: (signal: AbortSignal) => Promise<File>, signal: AbortSignal) => {
    const file = await read(signal)
    if (signal.aborted) return false
    addFiles([file])
    return true
  }
  const shelfUserId = attachable ? accountId : null
  const expressions = tray.expressionsShown && <ComposerExpressionPicker key={`${session}:${tray.trayTurn}`} mobile
    accountId={accountId} shelfUserId={shelfUserId} onClose={tray.close} onEmoji={emoji => editor.current?.insertText(emoji, 'selection')}
    onPackSticker={attachable ? toDraft : undefined}
    onSticker={shelfUserId ? (id, signal) => toDraft(async current => {
      const { stageStickerFile } = await import('@/lib/stickers/stickerLibraryRepository')
      return stageStickerFile(shelfUserId, id, current)
    }, signal) : undefined} />
  // A recent photo is ticked while the draft holds the file it became.
  const panel = tray.panel({ expressions, recent: { key: session,
    selected: new Set(draft.files.flatMap(file => recentPhotoOf(file) ?? [])),
    onRemove: photo => { const file = draft.files.find(held => recentPhotoOf(held) === photo.id); if (file) draft.remove(file) } } })
  return { actions: tray.actions, photoInputs: tray.photoInputs, panel, inputRef }
}
