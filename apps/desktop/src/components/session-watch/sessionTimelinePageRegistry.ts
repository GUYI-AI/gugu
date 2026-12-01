import type { ComponentType } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'

/** What PeekSessionTimeline hands the session page it draws. */
type PeekedSessionPageProps = { device: Device; session: SessionpageSessionSummary; local?: boolean; appPanel?: boolean; onBack: () => void }

/**
 * The session page (SessionTimelinePage), set by its own module when it is evaluated. PeekSessionTimeline reads it here
 * instead of importing it: that page draws an App's frame, whose peek draws PeekSessionTimeline, so an import back closes a
 * cycle. The page is in the shell's startup graph (App -> MainLayout -> AgentWatchPage), so it is set before anything renders.
 */
let page: ComponentType<PeekedSessionPageProps> | null = null

export function registerSessionTimelinePage(component: ComponentType<PeekedSessionPageProps>): void {
  page = component
}

export function sessionTimelinePage(): ComponentType<PeekedSessionPageProps> {
  if (!page) throw new Error('SessionTimelinePage is not loaded')
  return page
}
