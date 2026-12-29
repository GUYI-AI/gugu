import { useReplica } from '../../lib/replica'
import { groupAnnouncements } from '../../lib/groupAnnouncements'
import { firstLine } from './useGroupChatSettings'

/** The announcement a group's info page previews: the pinned one, else the newest (the server's order), its first line. */
export function useAnnouncementPreview(chatId: string): string | undefined {
  const announcements = useReplica(groupAnnouncements, [chatId])
  return (announcements.state === 'value' ? firstLine(announcements.value[0]?.content) : null) ?? undefined
}
