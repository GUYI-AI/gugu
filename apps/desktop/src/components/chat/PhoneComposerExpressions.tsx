import { lazy, Suspense, useEffect, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { Smile } from '@/lib/icons'
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import { ComposerToolbarButton } from './ComposerAttachButton'

export const ComposerExpressionPicker = lazy(() => import('./ComposerExpressionPicker'))

export function PhoneComposerExpressionButton({ open, disabled, matchMicrophone, onClick }: {
  open: boolean; disabled: boolean; matchMicrophone?: boolean; onClick: () => void
}) {
  const { t } = useTranslation('messaging')
  const title = t('composerExpressions.title')
  return <ComposerToolbarButton title={title} aria-label={title} aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
    data-phone-expressions="" data-phone-session-expression={matchMicrophone || undefined} data-testid="chat-composer-expressions" onClick={onClick}><Smile /></ComposerToolbarButton>
}

const doNotSendSticker = async () => false

/** Agent sessions support emoji insertion without adding a new sticker delivery path. */
export function useSessionComposerExpressions(editor: RefObject<PromptEditorRef | null>, enabled: boolean, session: string) {
  const { t } = useTranslation('messaging')
  const accountId = useSessionInputAccount()
  const scope = JSON.stringify([accountId, session])
  const [openScope, setOpenScope] = useState<string | null>(null)
  const open = enabled && openScope === scope
  useEffect(() => { setOpenScope(null) }, [enabled, scope])
  return {
    expressions: <PhoneComposerExpressionButton matchMicrophone open={open} disabled={!enabled} onClick={() => {
      if (document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable) document.activeElement.blur()
      setOpenScope(scope)
    }} />,
    panel: open && <Suspense fallback={<span role="status">{t('composerExpressions.loading')}</span>}>
      <ComposerExpressionPicker mobile accountId={accountId} canStage={false} onClose={() => setOpenScope(null)}
        onEmoji={emoji => editor.current?.insertText(emoji, 'selection')} onSticker={doNotSendSticker} />
    </Suspense>,
  }
}
