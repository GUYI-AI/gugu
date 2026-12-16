// @@@send-outbox (#1762 洞③/#1941) — 消息传输瞬态指示,从 MessageBubble 抽出(冻结文件净减)。
// sending = 虚线环流动(#5649,原小钟);failed 升级为 fail-loud 可见面(#1941 核心 + 拍板 b):
// **内联「未送达」红字**(不许只靠 15px 红圈——旧的纯装饰红圈正是 bug 的一部分)+ 点击弹出
// 重试/丢弃 popover。重试/丢弃经 useChatStore 直连 outbox(无 props 钻孔,冻结调用方零增行)。
// @@@1460 sent/delivered/read 仍归读回执圆环表达,本组件只管 sending/failed,返回 null 以外不重叠。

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
type Props = { state: MessageSendState; messageId: string; reason?: string | null; retryable?: boolean; phone?: boolean; blocks?: MessageItem['delivery_blocks']; undeliveredTo?: readonly string[]; slot?: CSSProperties }

export function MessageSendStatus(props: Props) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  return <>
    {props.blocks?.map((block) => <span key={block.agent_user_id} data-agent-delivery-block={block.reason} data-agent-id={block.agent_user_id}
      className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">
      {identitiesById[block.agent_user_id]?.display_name ? `${identitiesById[block.agent_user_id].display_name}: ` : ''}{t(block.reason === 'agent_archived' ? 'message.sendStatus.archived' : block.reason === 'identity_removed' ? 'message.sendStatus.removed' : 'message.sendStatus.refused')}
    </span>)}
    {/* 没有运行中的实例持有它叫醒的 agent:等不来,字直接写在气泡旁(手机没有悬停);写名字,因为群里的人是收到了的。 */}
    {props.undeliveredTo?.map((agentId) => <span key={agentId} data-send-state="undelivered" data-agent-id={agentId} title={t('agent.turnFailure.undelivered')}
      className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">
      {identitiesById[agentId]?.display_name ? `${identitiesById[agentId].display_name}: ` : ''}{t('message.sendStatus.undelivered')}
    </span>)}
    <MessageTransportStatus {...props} />
  </>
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
