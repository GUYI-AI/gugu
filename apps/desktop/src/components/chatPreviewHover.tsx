import { lazy } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useRowPreviewHover } from './rowPreviewHover'
import type { RowHoverCardController } from './ui/rowHoverCardController'

// Loaded on the first hover: the card mounts the chat's message list (MessageList), whose module graph a row or a link
// does not otherwise need.
const ChatPreviewCard = lazy(() => import('./ChatPreviewCard').then((module) => ({ default: module.ChatPreviewCard })))

/** A chat's preview on hover (useRowPreviewHover): the chat the reader is in, by its topic row or its link. */
export function useChatPreviewHover(controller: RowHoverCardController, chat: ChatItem | undefined, side?: 'right' | 'bottom') {
  return useRowPreviewHover(controller, chat, (preview) =>
    <ChatPreviewCard card={preview.card} rowKey={preview.rowKey} anchor={preview.anchor} chat={preview.subject} side={side} />)
}
