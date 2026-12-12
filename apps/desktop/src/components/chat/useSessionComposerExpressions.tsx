import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import ComposerExpressionPicker from './ComposerExpressionPicker'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { PhoneChatPaperclip } from '@/lib/icons'
import { ComposerToolbarButton } from './ComposerAttachButton'
import { PhoneComposerExpressionButton } from './PhoneComposerExpressions'
import './phone-chat-dock.css'

const doNotSendSticker = async () => false

/** Agent sessions and the new-agent page support emoji insertion without adding a new sticker delivery path. */
export function useSessionComposerExpressions(editor: RefObject<PromptEditorRef | null>, enabled: boolean, session: string) {
  const accountId = useSessionInputAccount()
  const scope = JSON.stringify([accountId, session])
  const [openScope, setOpenScope] = useState<string | null>(null)
  const open = enabled && openScope === scope
  useEffect(() => { setOpenScope(null) }, [enabled, scope])
  return {
    expressions: <PhoneComposerExpressionButton signedLayout open={open} disabled={!enabled} onClick={() => {
      if (document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable) document.activeElement.blur()
      setOpenScope(scope)
    }} />,
    panel: open && <ComposerExpressionPicker mobile accountId={accountId} canStage={false} onClose={() => setOpenScope(null)}
      onEmoji={emoji => editor.current?.insertText(emoji, 'selection')} onSticker={doNotSendSticker} />,
  }
}

/** The phone's one row of actions under an agent's text (mic, expressions, attach or send), the group chat's: an agent
 * session and the new-agent page draw this same one. */
export function sessionPhoneActions(expressions: ReactNode, attach?: { disabled: boolean; onClick: () => void }) {
  const label = translateSessionMessage('composer.addAttachment')
  return { signedLayout: true, expressions, attachment: attach && <ComposerToolbarButton title={label} aria-label={label} disabled={attach.disabled}
    data-phone-attachment="" onClick={attach.onClick}><PhoneChatPaperclip /></ComposerToolbarButton> }
}
