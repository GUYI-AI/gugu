import { useCallback, useRef, type RefObject } from 'react'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import ComposerExpressionPicker from './ComposerExpressionPicker'
import { usePhoneComposerTray } from './usePhoneComposerTray'

const doNotSendSticker = async () => false

/** The recent photo each picked file came from. Weak: a file the draft lets go of is not kept for its tick. */
const photoOfFile = new WeakMap<File, string>()

/**
 * An agent's phone composer (a session, or the new-agent page) takes the chat's one tray: emoji go into the draft,
 * picked files go to the host's own attachment entry. The host gives the files its draft holds now.
 */
export function useSessionPhoneTray({ mobile, enabled, shown, session, editor, fileInput, addFiles, draft }: {
  mobile: boolean; enabled: boolean; shown: boolean; session: string
  editor: RefObject<PromptEditorRef | null>
  fileInput: RefObject<HTMLInputElement | null>
  addFiles: (files: File[]) => void
  draft: { files: readonly File[]; remove: (file: File) => void }
}) {
  const accountId = useSessionInputAccount()
  const input = useRef<HTMLElement | null>(null)
  const inputRef = useCallback((element: HTMLElement | null) => { input.current = element }, [])
  const tray = usePhoneComposerTray({ mobile, enabled, animated: shown, scope: JSON.stringify([accountId, session]), input, fileInput,
    onPhotos: (files, recentPhotoId) => {
      addFiles(files)
      if (recentPhotoId && files[0]) photoOfFile.set(files[0], recentPhotoId)
    } })
  const expressions = tray.trayKind === 'expressions' && <ComposerExpressionPicker key={`${session}:${tray.trayTurn}`} mobile
    accountId={accountId} canStage={false} onClose={tray.close} onEmoji={emoji => editor.current?.insertText(emoji, 'selection')} onSticker={doNotSendSticker} />
  // A recent photo is ticked while the draft holds the file it became.
  const panel = tray.panel({ expressions, recent: { key: session,
    selected: new Set(draft.files.flatMap(file => photoOfFile.get(file) ?? [])),
    onRemove: photo => { const file = draft.files.find(held => photoOfFile.get(held) === photo.id); if (file) draft.remove(file) } } })
  return { actions: tray.actions, photoInputs: tray.photoInputs, panel, inputRef }
}
