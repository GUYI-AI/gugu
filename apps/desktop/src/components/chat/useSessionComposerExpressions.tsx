import { useEffect, useState, type RefObject } from 'react'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import ComposerExpressionPicker from './ComposerExpressionPicker'
import { PhoneComposerExpressionButton } from './PhoneComposerExpressions'

const doNotSendSticker = async () => false

/** Agent sessions and the new-agent page support emoji insertion without adding a new sticker delivery path. */
export function useSessionComposerExpressions(editor: RefObject<PromptEditorRef | null>, enabled: boolean, session: string, signedLayout = false) {
  const accountId = useSessionInputAccount()
  const scope = JSON.stringify([accountId, session])
  const [openScope, setOpenScope] = useState<string | null>(null)
  const open = enabled && openScope === scope
  useEffect(() => { setOpenScope(null) }, [enabled, scope])
  return {
    expressions: <PhoneComposerExpressionButton matchMicrophone={!signedLayout} signedLayout={signedLayout} open={open} disabled={!enabled} onClick={() => {
      if (document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable) document.activeElement.blur()
      setOpenScope(scope)
    }} />,
    panel: open && <ComposerExpressionPicker mobile accountId={accountId} canStage={false} onClose={() => setOpenScope(null)}
      onEmoji={emoji => editor.current?.insertText(emoji, 'selection')} onSticker={doNotSendSticker} />,
  }
}
