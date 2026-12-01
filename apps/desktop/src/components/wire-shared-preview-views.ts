import { lazy } from 'react'
import { setAppPeekView } from './appSlot/AppPeekSlot'
import { setChatPreviewCard } from './chatPreviewHover'
import { setLegacyDmHistoryView } from './legacy-dm-history/LegacyDmHistoryEntry'

// The entry chooses the views. Keep their host actions and message lists out of the triggers' module trees.
const AppPeek = lazy(() => import('./appSlot/AppPeek').then(({ AppPeek }) => ({ default: AppPeek })))
const ChatPreviewCard = lazy(() => import('./ChatPreviewCard').then(({ ChatPreviewCard }) => ({ default: ChatPreviewCard })))
const HistoryDialog = lazy(() => import('./legacy-dm-history/LegacyDmHistory').then(({ LegacyDmHistoryDialog }) => ({ default: LegacyDmHistoryDialog })))

export function wireSharedPreviewViews(): void {
  setAppPeekView(AppPeek)
  setChatPreviewCard(ChatPreviewCard)
  setLegacyDmHistoryView(HistoryDialog)
}
