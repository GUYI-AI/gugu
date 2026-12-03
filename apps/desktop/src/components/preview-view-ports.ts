import type { ComponentType } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { PeekTarget } from '../session/shared/extensions/app-runtime-protocol'
import type { RowHoverCardController } from './ui/rowHoverCardController'

export type AppPeekProps = {
  target: PeekTarget
  slotKey: string
  chatId?: string
  beside: boolean
  onClose: () => void
}

export type ChatPreviewCardProps = {
  card: RowHoverCardController
  rowKey: string
  anchor: () => Element | null
  chat: ChatItem
  side?: 'top' | 'right' | 'bottom' | 'left'
}

export type HistoryDialogProps = { sessionId?: string; onClose: () => void }

type PreviewViews = {
  appPeek: ComponentType<AppPeekProps>
  chatPreview: ComponentType<ChatPreviewCardProps>
  historyDialog: ComponentType<HistoryDialogProps>
}

export let previewViews: Readonly<Partial<PreviewViews>> = {}

export function setPreviewViews(views: PreviewViews): void {
  previewViews = views
}
