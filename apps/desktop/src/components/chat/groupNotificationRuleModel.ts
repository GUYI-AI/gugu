import type { NotificationLevel } from '@gugu/core/shared/types/chat'

export type GroupNotificationRules = { creatorId: string | null; levels: Readonly<Record<string, NotificationLevel>> }

/** The backend member_accepts_delivery predicate; this never alters the recipients carried by a send. */
export function memberAcceptsNotification(level: NotificationLevel, creatorMessage: boolean, named: boolean): boolean {
  return level !== 'none' && (level === 'all' || creatorMessage || named)
}
