import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { MESSAGE_BUBBLE_LAYOUT as layout } from '@gugu/core/shared/ui/messageBubbleLayout'
import { useToast } from '@/components/toastContext'
import { Button } from '@/components/ui/Button'
import { useActiveChatIdentity, useChatStore } from '@/store/chatContext'
import { replicaAccount } from '@/lib/replica'
import { rendererLogger } from '@/lib/log'
import { pendingQuestion } from './customerSupport'
import { useSupportDm } from './supportContext'

// These are ordinary, quoted chat messages. Their visible text is the answer the service accepts.
const replies = ['解决了', '还是不行'] as const

export function SupportReplies({ message, mobile }: { message: MessageItem; mobile: boolean }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const support = useSupportDm(useActiveChatIdentity())
  const { sendMessageToChat } = useChatStore('sendMessageToChat')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  if (!support || !pendingQuestion(support.customer, message)) return null

  const send = async (answer: typeof replies[number]) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    try {
      const account = replicaAccount().id
      const current = await support.reread()
      if (!account || replicaAccount().id !== account) return
      if (!pendingQuestion(current, message)) {
        toast(t('customerSupport.expired'), 'info')
        return
      }
      const id = await sendMessageToChat(message.chat_id, answer, { replyToMessageId: message.id })
      if (!id) throw new Error('Support answer was not queued')
      // The outbox owns retries after enqueue. Keep both buttons disabled until the question clears.
    } catch (error) {
      rendererLogger('support').error({ error }, 'Could not queue confirmation')
      toast(t('customerSupport.failed'), 'error')
      sending.current = false
      setBusy(false)
    }
  }
  const size = mobile ? 'phone' : 'desktop'
  const gutter = mobile ? 'var(--msg-avatar-gutter-touch)' : 'var(--msg-avatar-gutter)'
  return <div className="mt-2 flex flex-wrap gap-2" style={{ paddingInlineStart: `calc(${gutter} + ${layout.rowPadX[size] + layout.avatarGap[size]}px)` }}>
    {replies.map(answer => <Button key={answer} variant="option" disabled={busy} onClick={() => void send(answer)}>{answer}</Button>)}
  </div>
}
