import { useCallback, useRef, useState, type RefObject } from 'react'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import ComposerExpressionPicker from './ComposerExpressionPicker'
import { usePhoneComposerTray } from './usePhoneComposerTray'

const doNotSendSticker = async () => false

/**
 * An agent's phone composer (a session, or the new-agent page) takes the chat's one tray: emoji go into the draft,
 * picked files go to the host's own attachment entry. The host says which picked files its draft still holds.
 */
export function useSessionPhoneTray({ mobile, enabled, shown, session, editor, fileInput, addFiles, draft }: {
  mobile: boolean; enabled: boolean; shown: boolean; session: string
  editor: RefObject<PromptEditorRef | null>
  fileInput: RefObject<HTMLInputElement | null>
  addFiles: (files: File[]) => void
  draft: { holds: (file: File) => boolean; remove: (file: File) => void }
}) {
  const accountId = useSessionInputAccount()
  const input = useRef<HTMLElement | null>(null)
  const inputRef = useCallback((element: HTMLElement | null) => { input.current = element }, [])
  // A recent photo stays ticked while the draft holds the file it became.
  const [recent, setRecent] = useState<ReadonlyMap<string, File>>(new Map())
  const tray = usePhoneComposerTray({ mobile, enabled, animated: shown, scope: JSON.stringify([accountId, session]), input, fileInput,
    onPhotos: (files, recentPhotoId) => {
      addFiles(files)
      if (recentPhotoId && files[0]) setRecent(current => new Map(current).set(recentPhotoId, files[0]!))
    } })
  const expressions = tray.trayKind === 'expressions' && <ComposerExpressionPicker key={`${session}:${tray.trayTurn}`} mobile
    accountId={accountId} canStage={false} onClose={tray.close} onEmoji={emoji => editor.current?.insertText(emoji, 'selection')} onSticker={doNotSendSticker} />
  const panel = tray.panel({ expressions, recent: { key: session,
    selected: new Set([...recent].flatMap(([photo, file]) => draft.holds(file) ? [photo] : [])),
    onRemove: photo => { const file = recent.get(photo.id); if (file) draft.remove(file) } } })
  return { actions: tray.actions, photoInputs: tray.photoInputs, panel, inputRef }
}
