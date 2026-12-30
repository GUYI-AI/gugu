import { IdentityDetail } from '@/components/IdentityDetail'
import { useRosters } from '@/lib/rosterChanges'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import { Plus, Search } from '@/lib/icons'
import { groupInviteAccess } from '@/lib/groupMemberPermissions'
import { openGroupMemberPicker } from '@/lib/uiEvents'
import { GroupAvatarControl } from './GroupAvatarEditor'
import { useToast } from '../toastContext'
import { IconButton } from '../ui/IconButton'
import { useChatStore } from '@/store/chatContext'
import { searchInChat } from '@renderer/features/global-search/search-session'
import { getAppSettingValueSnapshot } from '@renderer/features/settings/app-settings-client'
import { getEffectiveHotkey } from '@renderer/lib/hooks/useKeyboardShortcuts'
import { formatHotkeyText } from '@renderer/lib/ui/shortcut-format'
import { openInfoTab } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { Avatar, TopicMark } from '../Avatar'
import { ConversationCard } from './ConversationCard'
import { useGroupChatSettings } from './useGroupChatSettings'
import { useHasSeat } from '../../hooks/useHasSeat'
import { useGroupDetailsEntryHint } from '@/lib/messages/groupDetailsEntryHint'

/**
 * The card of a chat (a person, a group, a topic). Mounted only while open: the group's settings are read then.
 * Its second row is 搜索聊天记录 (a chat has no restart, 第 16 版 #41); rename is the group's own rename (managers only).
 */
export function ChatConversationCard({ chat, name, avatar, isAgent, onClose }: {
  chat: ChatItem
  name: string
  avatar: string | null
  isAgent: boolean
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const showDetailsHint = useGroupDetailsEntryHint() && chat.kind === 'group'
  const { setChatNotificationLevel } = useChatStore('setChatNotificationLevel')
  const room = isRoomChat(chat.kind)
  const seated = useHasSeat(chat)
  const { toast } = useToast()
  const { settings, update, setAvatarUrl } = useGroupChatSettings(room ? chat.id : null)
  const findHotkey = getEffectiveHotkey('app.find', getAppSettingValueSnapshot('keyboard'))
  const { identitiesById } = useChatStore('identitiesById')
  const members = useRosters(room ? [chat.id] : [])[chat.id]
  // A topic's「+」 is its group's picker on this topic.
  const addTo = chat.kind === 'topic' ? (chat.source_chat_id ? { group: chat.source_chat_id, topic: chat.id } : null) : chat.kind === 'group' ? { group: chat.id } : null
  const canAdd = chat.status === 'active' && groupInviteAccess(settings).showInvite ? addTo : null
  // 设计稿名片第二行(群 / 话题):三个叠着的头像 + 「N 名成员」。私聊没有这一行。
  const subtitle = room && (members || canAdd) ? <>
    <span className="flex ps-1.5">{members?.slice(0, 3).map((id) => <span key={id} className="-ms-1.5 flex rounded-full ring-[1.5px] ring-[var(--popover)]">
      <Avatar name={identitiesById[id]?.display_name ?? ''} avatarUrl={identitiesById[id]?.avatar ?? null} seed={id} size={18} />
    </span>)}</span>
    {members && <span className="min-w-0 truncate">{t(chat.kind === 'topic' ? 'groupDetails.topicSummary' : 'group.settings.memberCount', { count: members.length })}</span>}
    {canAdd && <IconButton aria-label={t('group.memberList.addMembers')} title={t('group.memberList.addMembers')} size="sm" shape="pill" tone="strong"
      data-testid="conversation-card-add" onClick={() => { onClose(); openGroupMemberPicker(canAdd.group, canAdd.topic) }}><Plus /></IconButton>}
  </> : null
  return <ConversationCard
    avatar={chat.kind === 'topic' ? <TopicMark sourceId={chat.source_chat_id} size={44} /> : chat.kind === 'group'
      ? <GroupAvatarControl chatId={chat.id} name={name} settings={chat.status === 'active' ? settings : null} fallbackUrl={avatar}
          size={44} testId="conversation-card-avatar" setAvatarUrl={setAvatarUrl} onError={(error) => { if (error) toast(error, 'error') }} />
      : <Avatar name={name} avatarUrl={avatar} seed={chat.peer_user_id ?? undefined} isAgent={isAgent} size={44} />}
    name={name}
    subtitle={room ? subtitle : <IdentityDetail id={chat.peer_user_id} placement="card" name={name} agent={isAgent} />}
    onRename={room && settings?.can_manage ? async (next) => { if (!(await update({ name: next }))) throw new Error('group rename failed') } : null}
    notify={seated ? { on: (chat.notification_level ?? 'all') !== 'none', set: (on) => void setChatNotificationLevel(chat.id, on ? 'all' : 'none') } : null}
    action={{ icon: <Search size={16} />, label: t(room ? 'header.searchHistory' : 'header.searchChat'), testId: 'conversation-card-search',
      end: findHotkey ? formatHotkeyText(findHotkey) : undefined, run: () => { onClose(); searchInChat(chat.id) } }}
    onDetails={() => { onClose(); openInfoTab(chat.id, 'main') }}
    detailsHint={showDetailsHint ? t('conversationCard.groupDetailsHint') : undefined}
  />
}
