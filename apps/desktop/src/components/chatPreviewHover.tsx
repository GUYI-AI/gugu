import type { ComponentType } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useRowPreviewHover } from './rowPreviewHover'
import type { RowHoverCardController } from './ui/rowHoverCardController'

export type ChatPreviewCardProps = {
  card: RowHoverCardController
  rowKey: string
  anchor: () => Element | null
  chat: ChatItem
  side?: 'top' | 'right' | 'bottom' | 'left'
}

let PreviewCard: ComponentType<ChatPreviewCardProps> | undefined

export function setChatPreviewCard(card: ComponentType<ChatPreviewCardProps>): void {
  PreviewCard = card
}

/** A chat's preview on hover (useRowPreviewHover): the chat the reader is in, by its topic row or its link. */
export function useChatPreviewHover(controller: RowHoverCardController, chat: ChatItem | undefined, side?: 'right' | 'bottom') {
  const Card = PreviewCard
  return useRowPreviewHover(controller, Card ? chat : undefined, (preview) =>
    Card && <Card card={preview.card} rowKey={preview.rowKey} anchor={preview.anchor} chat={preview.subject} side={side} />)
}
