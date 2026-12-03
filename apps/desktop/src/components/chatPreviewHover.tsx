import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useRowPreviewHover } from './rowPreviewHover'
import { previewViews } from './preview-view-ports'
import type { RowHoverCardController } from './ui/rowHoverCardController'

/** A chat's preview on hover (useRowPreviewHover): the chat the reader is in, by its topic row or its link. */
export function useChatPreviewHover(controller: RowHoverCardController, chat: ChatItem | undefined, side?: 'right' | 'bottom') {
  const Card = previewViews.chatPreview
  return useRowPreviewHover(controller, Card ? chat : undefined, (preview) =>
    Card && <Card card={preview.card} rowKey={preview.rowKey} anchor={preview.anchor} chat={preview.subject} side={side} />)
}
