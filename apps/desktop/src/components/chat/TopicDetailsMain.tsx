import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { ChevronLeft, LogOut, MessageSquare, Plug } from '@/lib/icons'
import { Avatar } from '../Avatar'
import { groupInviteAccess } from '@/lib/groupMemberPermissions'
import { SettingsNavRow } from './groupSettingsUi'
import { Unknown } from '../ui/Unknown'
import { TopicAddButton } from './RoomCardActions'
import { chatService } from '@/lib/chat'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { useChatStore } from '@/store/chatContext'
import { useContactAliases } from '@/hooks/useContactAliases'
import { useRoomCollab } from '../../hooks/useRoomCollab'
import { DetailsGroupTitle, DetailsHero, DetailsPage, DetailsRow } from '../details/DetailsParts'
import { Button } from '../ui/Button'
import { ChatDetailsQuickActions } from './ChatDetailsQuickActions'
import { ChatManagementActions, PhoneChatDetails } from './ChatManagementActions'
import { GroupMembersBlock } from './GroupInfoRows'
import { TopicNameEdit } from './TopicNameEdit'
import { groupRoleRevision, useGroupChatSettings } from './useGroupChatSettings'
import { TopicMark } from './TopicMark'
import { useUnifiedMembers } from './useUnifiedMembers'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { TopicWebhookPages } from './TopicWebhookPages'
import { useDetailsPages, webhookIdOf, webhookPage } from './useSettingsPages'

type TopicPage = 'main' | 'members' | 'webhooks' | ReturnType<typeof webhookPage>

function topicWebhookRoute(source: ChatItem | undefined, manager: boolean, page: TopicPage) {
  if (source?.kind !== 'group' || !manager) return { available: false, open: false, selected: null }
  const selected = webhookIdOf(page)
  return { available: true, open: page === 'webhooks' || selected !== null, selected }
}

function TopicWebhookEntry({ phone, onOpen }: { phone: boolean; onOpen: () => void }) {
  const { t } = useTranslation('messaging')
  const title = t('group.webhooks.title')
  const entry = { testId: 'topic-settings-webhooks', onClick: onOpen }
  return phone
    ? <SettingsNavRow title={title} {...entry} />
    : <DetailsRow icon={<Plug />} label={title} chevron {...entry} />
}

const OPENS_ON_MAIN = ['main'] as const

/**
 * 话题(第 16 版:点话题 = 换主会话)的「详情」:来源头像加井号 + 话题名(能改的人点了改)+来源对话;话题成员块(进话题成员页);
 * 搜索聊天记录 / 文件 / 应用 / 回到来源对话;「聊天」一组;红色「退出话题」—— 和话题成员页里把自己移出是同一个动作(只是不再收通知,
 * 来源群里照样看得见,所以 ❌ 从本地列表抹掉),没有群公告那一组。
 */
export function TopicDetailsMain({ chat, opening, currentUserId, membersPage, onClose, onSetNotificationLevel, onTogglePinned }: {
  chat: ChatItem
  /** Which open of the info tab this is (its `at`): the page walked into is kept for it, the next open starts on the details. */
  opening: number | undefined
  onClose?: () => void
  /** The mobile list supplies its own back button. Only the desktop adds a 「‹ 详情」 row. */
  membersPage: (back: () => void) => ReactNode
  currentUserId: string | null
  onSetNotificationLevel: (level: NotificationLevel) => Promise<void>
  onTogglePinned: (pinned: boolean) => Promise<void>
}) {
  const { t } = useTranslation('messaging')
  const sourceChatId = chat.source_chat_id ?? null
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const source = sourceChatId ? chats.find((row) => row.id === sourceChatId) : undefined
  const sourceName = source && chatDisplayName(source, identitiesById[source.peer_user_id ?? '']?.display_name)
  const { snapshot, authorityRevision } = useRoomCollab(chat.id, 'topic', sourceChatId)
  const { settings } = useGroupChatSettings(chat.id, snapshot ? groupRoleRevision(snapshot, currentUserId) : undefined, authorityRevision)
  // Same stack as the group info (useDetailsPages): the same open comes back on the page it was left on, a new open on the details.
  const { page, push, pop } = useDetailsPages<TopicPage>(chat.id, opening, OPENS_ON_MAIN)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = chat.name || t('topic.untitled')
  const roster = useUnifiedMembers(snapshot)
  const memberIds = roster.map((member) => member.id)
  const total = snapshot ? snapshot.humans.length + snapshot.agents.length : null

  const canManage = settings?.can_manage === true
  const route = topicWebhookRoute(source, canManage, page)
  const webhooks = route.available && <TopicWebhookEntry phone={Boolean(onClose)} onOpen={() => push('webhooks')} />
  if (route.open) {
    return <TopicWebhookPages topicId={chat.id} topicName={name} members={roster} selected={route.selected}
      onOpen={(id) => push(webhookPage(id))} onBack={() => pop()} />
  }
  if (page === 'members') return onClose ? membersPage(() => pop()) : (
    <div className="flex min-h-0 flex-1 flex-col">
      <ButtonPrimitive data-testid="topic-details-back" onClick={() => pop()}
        className="flex h-10 shrink-0 items-center gap-1 px-4 text-[length:var(--font-body)] text-[var(--muted-fg)] hover:text-[var(--fg)]">
        <ChevronLeft className="size-4" />{t('conversationCard.details')}
      </ButtonPrimitive>
      {membersPage(() => pop())}
    </div>
  )

  const leave = async () => {
    if (!currentUserId || leaving) return
    setLeaving(true)
    setError(null)
    try {
      await chatService.removeGroupMember(chat.id, currentUserId)
      setConfirmLeave(false)
    } catch (err) {
      rendererLogger('chat/topic-details').error({ error: err, chatId: chat.id }, 'leave topic failed')
      setError(messageForUser(err))
    } finally {
      setLeaving(false)
    }
  }

  const sourceLabel = sourceName ? t(source?.kind === 'dm' ? 'groupDetails.directTopicSource' : 'groupDetails.topicSource', { name: sourceName }) : null
  const hero = (
    <DetailsHero
      avatar={<TopicMark sourceId={sourceChatId} size={64} glyph={30} />}
      name={<TopicNameEdit hero chatId={chat.id} name={name} canEdit={canManage} />}
      sub={sourceLabel}
    />
  )
  const members = { topic: chat, chatId: chat.id, settings, memberIds, total, onOpen: () => push('members') }
  const exit = <TopicExitAction confirming={confirmLeave} leaving={leaving} error={error}
    canLeave={Boolean(currentUserId)} phone={Boolean(onClose)} onConfirm={setConfirmLeave} onLeave={leave} />
  const actions = { activeChat: chat, onSetNotificationLevel, onTogglePinned }
  if (onClose) return <PhoneChatDetails {...actions} onClose={onClose} footer={<>{webhooks}{exit}</>}>
    <div className="gg-room-identity">
      <div className="gg-room-name gg-phone-topic-name">
        <span className="gg-room-topic-mark"><MessageSquare size={20} aria-hidden /></span>
        <TopicNameEdit phoneTopic chatId={chat.id} name={name} canEdit={canManage} />
      </div>
      {sourceLabel && <small>{sourceLabel}</small>}
    </div>
    <div className="gg-phone-topic-roster">
      <div className="gg-phone-topic-members-head">
        <SettingsNavRow title={t('group.memberList.titleTopic')} testId="group-settings-members" onClick={members.onOpen} value={<>
          <span className="me-2 inline-flex" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            <TopicAddButton chat={chat} canAdd={chat.status === 'active' && groupInviteAccess('topic', settings).showInvite} size="sm" />
          </span>
          {total ?? <Unknown className="w-[2ch]" />}
        </>} />
      </div>
      <PhoneTopicMemberPreview ids={memberIds} viewerId={currentUserId} identities={identitiesById} />
    </div>
  </PhoneChatDetails>
  return (
    <DetailsPage testId="topic-details">
      {hero}
      <GroupMembersBlock {...members} people={null} agents={null} />
      <ChatDetailsQuickActions chatId={chat.id} kind={chat.kind} sourceChatId={sourceChatId ?? undefined} sourceKind={source?.kind} />
      <DetailsGroupTitle>{t('group.settings.sectionChat')}</DetailsGroupTitle>
      <ChatManagementActions {...actions} appearance="details" />
      {webhooks}
      {exit}
    </DetailsPage>
  )
}

function PhoneTopicMemberPreview({ ids, viewerId, identities }: {
  ids: readonly string[]
  viewerId: string | null
  identities: Record<string, { display_name?: string | null; avatar?: string | null }>
}) {
  const { t } = useTranslation('messaging')
  const aliases = useContactAliases()
  if (!ids.length) return null
  return <ul data-testid="phone-topic-member-preview" className="gg-phone-topic-member-preview">
    {ids.slice(0, 9).map((id) => {
      const person = identities[id]
      const label = id === viewerId ? t('topic.memberSelf') : aliases[id] || person?.display_name
      return <li key={id}>
        <Avatar name={person?.display_name ?? ''} avatarUrl={person?.avatar ?? null} seed={id} size={32} />
        {label && <span title={label}>{label}</span>}
      </li>
    })}
  </ul>
}

function TopicExitAction({ confirming, leaving, error, canLeave, phone, onConfirm, onLeave }: {
  confirming: boolean
  leaving: boolean
  error: string | null
  canLeave: boolean
  phone: boolean
  onConfirm: (active: boolean) => void
  onLeave: () => Promise<void>
}) {
  const { t } = useTranslation('messaging')
  return <>
    {confirming ? (
      <div className="mt-2">
        <p className="mb-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{t('topic.leaveHint')}</p>
        <div className="flex gap-2">
          <Button variant="danger" size="sm" disabled={leaving} className="flex-1" onClick={() => { void onLeave() }}>{t('topic.leave')}</Button>
          <Button variant="secondary" size="sm" disabled={leaving} className="flex-1" onClick={() => onConfirm(false)}>{t('common.cancel')}</Button>
        </div>
      </div>
    ) : canLeave && phone ? (
      <ButtonPrimitive type="button" data-testid="topic-details-leave" className="gg-phone-topic-leave" onClick={() => onConfirm(true)}>
        {t('topic.leave')}
      </ButtonPrimitive>
    ) : canLeave ? <DetailsRow icon={<LogOut />} label={t('topic.leave')} testId="topic-details-leave" danger onClick={() => onConfirm(true)} /> : null}
    {error ? <div role="alert" className="pt-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{error}</div> : null}
  </>
}
