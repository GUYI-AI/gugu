import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { MESSAGE_BUBBLE_LAYOUT as layout } from '@gugu/core/shared/ui/messageBubbleLayout'
import { useToast } from '@/components/toastContext'
import { Button } from '@/components/ui/Button'
import { useActiveChatIdentity } from '@/store/chatContext'
import { confirmSupportQuestion } from './supportApi'
import { rendererLogger } from '@/lib/log'
import { pendingQuestion } from './customerSupport'
import { useSupportDm } from './supportContext'

const replyInset = {
  phone: { paddingInlineStart: `calc(var(--msg-avatar-gutter-touch) + ${layout.rowPadX.phone + layout.avatarGap.phone}px)` },
  desktop: { paddingInlineStart: `calc(var(--msg-avatar-gutter) + ${layout.rowPadX.desktop + layout.avatarGap.desktop}px)` },
}

export function SupportReplies({ message, mobile }: { message: MessageItem; mobile: boolean }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const support = useSupportDm(useActiveChatIdentity())
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  if (!support || !pendingQuestion(support, message)) return null

  const send = async (solved: boolean) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    try {
      const result = await confirmSupportQuestion(message.id, solved)
      if (result === 'expired') toast(t('customerSupport.expired'), 'info')
    } catch (error) {
      rendererLogger('support').error({ error }, 'Could not confirm support question')
      toast(t('customerSupport.failed'), 'error')
      sending.current = false
      setBusy(false)
    }
  }
  return <div className="mt-2 flex flex-wrap gap-2" style={mobile ? replyInset.phone : replyInset.desktop}>
    <Button variant="option" disabled={busy} onClick={() => void send(true)}>{t('customerSupport.solved')}</Button>
    <Button variant="option" disabled={busy} onClick={() => void send(false)}>{t('customerSupport.unresolved')}</Button>
  </div>
}
