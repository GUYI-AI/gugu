// @@@send-outbox (#1762 洞③/#1941) — 消息传输瞬态指示,从 MessageBubble 抽出(冻结文件净减)。
// sending = 虚线环流动(#5649,原小钟);failed 升级为 fail-loud 可见面(#1941 核心 + 拍板 b):
// **内联「未送达」红字**(不许只靠 15px 红圈——旧的纯装饰红圈正是 bug 的一部分)+ 点击弹出
// 重试/丢弃 popover。重试/丢弃经 useChatStore 直连 outbox(无 props 钻孔,冻结调用方零增行)。
// @@@1460 sent/delivered/read 仍归读回执圆环表达,本组件只管 sending/failed,返回 null 以外不重叠。

import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { failureWords } from '@/lib/failureWords'
import { isFileLimit } from '@/lib/files/fileLimitNotice'
import { useContactAliases } from '../../hooks/useContactAliases'
import { shownAs } from '../../lib/contactDisplayName'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageSendState, MessageItem } from '@gugu/core/shared/types/chat'
import { useChatStore } from '../../store/chatContext'
import { FailedSendStatus } from './FailedSendStatus'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { useMessageAlbum } from './MessageAlbumContext'
import { MessageSendingIndicator } from './MessageSendingIndicator'

// slot: where the bubble keeps its status mark (messageStatusSlot); the sending ring sits there, as the read receipt does after it.
type Props = { state: MessageSendState; messageId: string; reason?: string | null; retryable?: boolean; phone?: boolean; slot?: CSSProperties }

export function MessageSendStatus(props: Props) {
  return <MessageTransportStatus {...props} />
}

type DeliveryReason = 'undelivered' | 'archived' | 'removed' | 'refused'
const REASON_TEXT: Record<DeliveryReason, string> = {
  undelivered: 'message.sendStatus.undelivered', archived: 'message.sendStatus.archived',
  removed: 'message.sendStatus.removed', refused: 'message.sendStatus.refused',
}
// Each reason is one whole sentence with the names in it, so a translator sees the line as it is read.
const NAMED_TEXT: Record<DeliveryReason, string> = {
  undelivered: 'message.sendStatus.named.undelivered', archived: 'message.sendStatus.named.archived',
  removed: 'message.sendStatus.named.removed', refused: 'message.sendStatus.named.refused',
}

/**
 * @@@delivery-notice — who this message did not reach, under the bubble on its own side: one line per reason
 * ("A, B, C: instance not running, not delivered"), names wrapping in full (a phone has no hover). It never sits
 * beside the bubble, so it never narrows or moves it.
 */
export function MessageDeliveryNotice({ blocks, undeliveredTo, failure, final }: { failure?: string | null; /** No resend is offered, so why stays in sight. */ final?: boolean; blocks?: MessageItem['delivery_blocks']; undeliveredTo?: readonly string[] }) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const aliases = useContactAliases()
  const lines = new Map<DeliveryReason, string[]>()
  const add = (reason: DeliveryReason, agentId: string) => lines.set(reason, [...lines.get(reason) ?? [], agentId])
  for (const agentId of undeliveredTo ?? []) add('undelivered', agentId)
  for (const block of blocks ?? []) add(block.reason === 'agent_archived' ? 'archived' : block.reason === 'identity_removed' ? 'removed' : 'refused', block.agent_user_id)
  const limit = resourceLimitMessage(failure)
  const refusal = final && failure ? failureWords(failure) : limit && !isFileLimit(limit) ? limit : null
  if (lines.size === 0 && !refusal) return null
  return <div data-message-delivery-notice="" className="flex flex-col items-end text-end text-[length:var(--font-caption)] text-[var(--text-secondary)]">
    {refusal && <span role="alert" className="text-[var(--danger-fg)]">{refusal}</span>}
    {[...lines].map(([reason, agentIds]) => {
      const names = agentIds.map(agentId => shownAs(identitiesById[agentId]?.display_name ?? '', aliases[agentId])).filter(Boolean).join(t('shareIntake.listSeparator'))
      return <span key={reason} data-send-state={reason === 'undelivered' ? 'undelivered' : undefined} data-agent-delivery-block={reason === 'undelivered' ? undefined : reason}
        data-agent-ids={agentIds.join(',')} title={reason === 'undelivered' ? t('agent.turnFailure.undelivered') : undefined}>
        {names ? t(NAMED_TEXT[reason], { names }) : t(REASON_TEXT[reason])}
      </span>
    })}
  </div>
}

function MessageTransportStatus({ state, messageId, reason, retryable = true, phone, slot }: Props) {
  const { t } = useTranslation('messaging')
  const { retrySend, discardSend } = useChatStore('retrySend', 'discardSend')
  // #2581 A send of several files: what failed is the failed files, and only they are resent or dropped.
  const album = useMessageAlbum(messageId)

  // The message's own transport only: its files' bytes going up are drawn on the files (owner 11-15), never here.
  const sending = <MessageSendingIndicator label={t('message.sendStatus.sending')} title={t('message.sendStatus.sending')} />
  if (state === 'sending') return slot ? <span style={slot}>{sending}</span> : sending

  const failed = album?.filter(member => member.local_send_state === 'failed')
  if (state === 'failed' && failed?.length) {
    const images = failed.every(member => { const file = parseAttachmentContent(member.content, member); return !!file && isRenderableImage(file.fileName, file.mimeType) })
    const retry = failed.filter(member => member.local_send_retryable !== false)
    return <FailedSendStatus phone={phone} reason={reason} label={t(images ? 'message.sendStatus.albumImagesFailed' : 'message.sendStatus.albumFilesFailed', { count: failed.length })}
      onRetry={retry.length ? () => { for (const member of retry) retrySend(member.id) } : undefined}
      onDiscard={() => { for (const member of failed) discardSend(member.id) }} />
  }
  if (state === 'failed') return <FailedSendStatus phone={phone} reason={reason} onRetry={retryable ? () => retrySend(messageId) : undefined} onDiscard={() => discardSend(messageId)} />

  // sent/delivered/read → 读回执圆环表达(@@@1460),这里不重复指示
  return null
}
