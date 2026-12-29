import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ReportTarget } from '@/lib/safety/safety'

export const REPORT_OPEN = 'gugu:report-open'

/** Opens the report sheet (SafetyHost), from a menu anywhere. */
export function openReport(target: ReportTarget): void {
  window.dispatchEvent(new CustomEvent(REPORT_OPEN, { detail: target }))
}

/** The report row of a message's menu: somebody else's sent chat message only. */
export function reportMessageAction(message: MessageItem, name: string, done: () => void): (() => void) | undefined {
  if (message.is_mine || message.seq <= 0 || !message.sender_user_id || message.content_type === 'system') return undefined
  return () => { openReport({ kind: 'message', id: message.id, name }); done() }
}
