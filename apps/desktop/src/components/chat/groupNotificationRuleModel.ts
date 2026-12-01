import type { NotificationLevel } from '@gugu/core/shared/types/chat'

export type GroupNotificationRules = {
  creatorId: string | null
  levels: Readonly<Record<string, NotificationLevel>>
  /** Topic only: source-line members without a row here, whom an @ joins at the column default ('all') before delivery. */
  joinOnMention?: readonly string[]
}

/** A member's level for this message: their row, or (named in a topic) the row an @ gives them; undefined = unknown. */
export function memberNotificationLevel(rules: GroupNotificationRules, userId: string, named: boolean): NotificationLevel | undefined {
  return rules.levels[userId] ?? (named && rules.joinOnMention?.includes(userId) ? 'all' : undefined)
}

/** The backend member_accepts_delivery predicate; this never alters the recipients carried by a send. */
export function memberAcceptsNotification(level: NotificationLevel, creatorMessage: boolean, named: boolean): boolean {
  return level !== 'none' && (level === 'all' || creatorMessage || named)
}
