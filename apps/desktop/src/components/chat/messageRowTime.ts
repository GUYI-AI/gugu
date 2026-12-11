import type { MessageItem } from '@gugu/core/shared/types/chat'
import { differenceInCalendarDays, formatClock } from '@/i18n/format'

/** 每条消息的时刻,本地时区,写法同界面其它时刻。 */
export function fmtMsgTime(iso: string): string {
  return formatClock(iso)
}

// Five minutes keeps row-level timeline breaks sparse; shorter gaps already have bubble timestamps.
export function shouldShowTimeDivider(messages: MessageItem[], index: number, phoneToday?: Date): boolean {
  if (index === 0) {
    const first = messages[0]
    return !phoneToday || !first || first.content_type !== 'text' || first.is_whisper || !!first.unreadable
      || differenceInCalendarDays(phoneToday, Date.parse(first.created_at)) !== 0
  }
  const previous = new Date(messages[index - 1].created_at).getTime()
  const current = new Date(messages[index].created_at).getTime()
  return current - previous >= 5 * 60 * 1000
}
