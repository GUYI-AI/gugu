import { PhoneChatToolRows } from './GroupInfoRows'
import { requestGroupAgentCreation } from '@/lib/uiEvents'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { ChevronLeft, LogOut } from '@/lib/icons'
import { Avatar, TopicMark } from '../Avatar'
import { groupInviteAccess } from '@/lib/groupMemberPermissions'
import { SettingsNavRow } from './groupSettingsUi'
import { Unknown } from '../ui/Unknown'
import { TopicAddButton } from './GroupAddMenu'
import { chatService } from '@/lib/chat'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { useChatStore } from '@/store/chatContext'
import { useContactAliases } from '@/hooks/useContactAliases'
import { useHasSeat } from '@/hooks/useHasSeat'
import { useRoomCollab } from '../../hooks/useRoomCollab'
import { DetailsGroupTitle, DetailsHero, DetailsPage, DetailsRow } from '../details/DetailsParts'
import { Button } from '../ui/Button'
import { ChatManagementActions, PhoneChatDetails } from './ChatManagementActions'
import { GroupMembersBlock } from './GroupInfoRows'
import { TopicNameEdit } from './TopicNameEdit'
import { groupRoleRevision, useGroupChatSettings } from './useGroupChatSettings'
import { useUnifiedMembers } from './useUnifiedMembers'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { isWebhooksPage, useDetailsPages, type WebhooksPage } from './useSettingsPages'
import { TopicWebhookEntry, TopicWebhookPages } from './TopicWebhooks'

const OPENS_ON_MAIN = ['main'] as const

/**
 * 话题(第 16 版:点话题 = 换主会话)的「详情」:来源头像加井号 + 话题名(能改的人点了改)+来源对话;话题成员块(进话题成员页);
 * 搜索聊天记录 / 文件 / 应用 / 回到来源对话;「聊天」一组;来源群的群主/管理员多一组「外部通知」(话题自己的 Webhook);红色「退出话题」—— 和话题成员页里把自己移出是同一个动作(只是不再收通知,
 * 来源群里照样看得见,所以 ❌ 从本地列表抹掉),没有群公告那一组。
 * 「聊天」和「退出话题」只给话题里的人(useHasSeat):来源群的人可以读没加入的话题,那里没有自己的东西可设。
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
  const seated = useHasSeat(chat)
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const source = sourceChatId ? chats.find((row) => row.id === sourceChatId) : undefined
  const sourceName = source && chatDisplayName(source, identitiesById[source.peer_user_id ?? '']?.display_name)
  const { snapshot, authorityRevision } = useRoomCollab(chat.id, 'topic', sourceChatId)
  const { settings } = useGroupChatSettings(chat.id, snapshot ? groupRoleRevision(snapshot, currentUserId) : undefined, authorityRevision)
  // Same stack as the group info (useDetailsPages): the same open comes back on the page it was left on, a new open on the details.
  const { page, push, pop } = useDetailsPages<'main' | 'members' | WebhooksPage>(chat.id, opening, OPENS_ON_MAIN)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = chat.name || t('topic.untitled')
  const roster = useUnifiedMembers(snapshot)
  const memberIds = roster.map((member) => member.id)
  const total = snapshot ? snapshot.humans.length + snapshot.agents.length : null

  if (page === 'members') return onClose ? membersPage(() => pop()) : (
    <div className="flex min-h-0 flex-1 flex-col">
      <ButtonPrimitive data-testid="topic-details-back" onClick={() => pop()}
        className="flex h-10 shrink-0 items-center gap-1 px-4 text-[length:var(--font-body)] text-[var(--muted-fg)] hover:text-[var(--fg)]">
        <ChevronLeft className="size-4" />{t('conversationCard.details')}
      </ButtonPrimitive>
      {membersPage(() => pop())}
    </div>
  )

  if (isWebhooksPage(page)) return <TopicWebhookPages chatId={chat.id} members={roster} page={page} push={push} pop={pop} onClose={onClose} />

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

  const hero = (
    <DetailsHero
      avatar={<TopicMark sourceId={sourceChatId} size={64} glyph={30} />}
      name={<TopicNameEdit hero chatId={chat.id} name={name} canEdit={settings?.can_manage === true} />}
      sub={sourceName ? t(source?.kind === 'dm' ? 'groupDetails.directTopicSource' : 'groupDetails.topicSource', { name: sourceName }) : null}
    />
  )
  const members = { topic: chat, chatId: chat.id, settings, memberIds, total, onOpen: () => push('members') }
  const exit = <TopicExitAction confirming={confirmLeave} leaving={leaving} error={error}
    canLeave={seated} phone={Boolean(onClose)} onConfirm={setConfirmLeave} onLeave={leave} />
  const actions = { activeChat: chat, onSetNotificationLevel, onTogglePinned }
  const webhookEntry = <TopicWebhookEntry chatId={chat.id} source={source} settings={settings} phone={onClose !== undefined} onOpen={() => push('webhooks')} />
  if (onClose) return <PhoneChatDetails {...actions} onClose={onClose} footer={<>{webhookEntry}{exit}</>}>
    <div className="gg-room-identity">
      <div className="gg-room-name gg-phone-topic-name">
        <TopicMark sourceId={sourceChatId} size={40} />
        <TopicNameEdit phoneTopic chatId={chat.id} name={name} canEdit={settings?.can_manage === true} />
      </div>
      {sourceName && <small>{t(source?.kind === 'dm' ? 'groupDetails.directTopicSource' : 'groupDetails.topicSource', { name: sourceName })}</small>}
    </div>
    <div className="gg-phone-topic-roster">
      <div className="gg-phone-topic-members-head">
        <SettingsNavRow title={t('group.memberList.titleTopic')} testId="group-settings-members" onClick={members.onOpen} value={<>
          <span className="me-2 inline-flex" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            <TopicAddButton chat={chat} canAdd={chat.status === 'active' && groupInviteAccess(settings).showInvite} size="sm" />
          </span>
          {total ?? <Unknown className="w-[2ch]" />}
        </>} />
      </div>
      <PhoneTopicMemberPreview ids={memberIds} viewerId={currentUserId} identities={identitiesById} />
    </div>
    <PhoneChatToolRows chatId={chat.id} />
    <TopicCreateAgentRow chat={chat} source={source} />
  </PhoneChatDetails>
  return (
    <DetailsPage testId="topic-details">
      {hero}
      <GroupMembersBlock {...members} people={null} agents={null} />
      <ChatManagementActions {...actions} appearance="details" heading={<DetailsGroupTitle>{t('group.settings.sectionChat')}</DetailsGroupTitle>} />
      {webhookEntry}
      {exit}
    </DetailsPage>
  )
}

function TopicCreateAgentRow({ chat, source }: { chat: ChatItem; source?: ChatItem }) {
  const { t } = useTranslation('messaging')
  if (chat.status !== 'active' || source?.kind !== 'group' || source.status !== 'active') return null
  return <SettingsNavRow title={t('chatList.createAgent')} testId="topic-create-agent" onClick={() => requestGroupAgentCreation(source.id)} />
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
