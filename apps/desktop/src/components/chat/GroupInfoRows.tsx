import { useRef, useState } from 'react'
import { searchInChat } from '@renderer/features/global-search/search-session'
import { openApp } from '../appSlot/useOpenApp'
import { ChatAppsPicker } from './ChatAppsPicker'
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem, GroupChatSettings } from '@gugu/core/shared/types/chat'
import { groupInviteAccess } from '../../lib/groupMemberPermissions'
import { openPanelItem } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { folderItem } from '../../session/renderer/features/chats/chat-tabs/chat-panel-item'
import { useChatStore } from '../../store/chatContext'
import { Avatar } from '../Avatar'
import { AliasInput } from '../contacts/AliasInput'
import { DetailsRow } from '../details/DetailsParts'
import { updateDisplayAlias } from '../../lib/displayOverrides'
import { useAuth } from '../../store/auth'
import { useContactsStore } from '../../store/contactsContext'
import { useAliasTarget } from '../../hooks/useDirectoryAliases'
import { useChatFolderName } from './chatFolderName'
import { GroupAddMenu, TopicAddButton } from './GroupAddMenu'
import { SettingsNavRow } from './groupSettingsUi'
import { Unknown } from '../ui/Unknown'
import { ChevronRight, Pencil, Tag } from '@/lib/icons'
import { useAnnouncementPreview } from './useAnnouncementPreview'

// 群信息主页上的行:群成员(头像、「+」、人数)、这个群的文件夹、我给它的备注。从 GroupMembersSection 拆出来,各自只做一件事。

// The faces give way on a narrow row: whole ones that do not fit wrap onto a second line this box does not show (paddingLeft
// keeps the first face's -6px overlap inside it); 「+」 and the count keep their room.
const memberStackStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', minWidth: 0, height: 24, overflow: 'hidden', paddingLeft: 4, marginRight: 8 }
const memberStackItemStyle: CSSProperties = { display: 'inline-flex', marginLeft: -4, borderRadius: 'var(--radius-avatar)' }
const inviteSlotStyle: CSSProperties = { display: 'inline-flex', marginRight: 8 }
const MEMBER_PREVIEW_COUNT = 5

/**
 * 群成员那一行:点这一行进成员页;头像后面的「+」是群的那一个添加菜单(GroupAddMenu,同成员页标题),
 * 选人页开在这一页上面,关了还在这一页。「+」在这一行里面,所以它(连同传送出去的菜单、选人页)的点击和按键不往上冒。
 */
export function GroupMembersRow({ chatId, settings, memberIds, total, onOpen, topic }: {
  /** A topic's: 「话题成员 N 人」, its 「+」 the topic's (TopicAddButton). */
  topic?: ChatItem
  chatId: string
  settings: GroupChatSettings | null
  memberIds: readonly string[]
  /** null until the roster is read. */
  total: number | null
  onOpen: () => void
}) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const contain = (event: MouseEvent | KeyboardEvent) => event.stopPropagation()
  return (
    <SettingsNavRow
      title={t(topic ? 'group.memberList.titleTopic' : 'group.settings.members')}
      testId="group-settings-members"
      onClick={onOpen}
      value={(
        <>
          <span className="gg-room-member-faces" style={memberStackStyle}>
            {memberIds.slice(0, MEMBER_PREVIEW_COUNT).map((id) => (
              <span key={id} className="gg-room-member-face" style={memberStackItemStyle}>
                <Avatar name={identitiesById[id]?.display_name ?? ''} avatarUrl={identitiesById[id]?.avatar ?? null} seed={id} size={24} />
              </span>
            ))}
          </span>
          <span style={inviteSlotStyle} onClick={contain} onKeyDown={contain}>
            {topic ? <TopicAddButton chat={topic} canAdd={topic.status === 'active' && groupInviteAccess(settings).showInvite} size="sm" />
              : <GroupAddMenu chatId={chatId} canAddMembers={groupInviteAccess(settings).showInvite} size="sm" />}
          </span>
          {total ?? <Unknown className="w-[2ch]" />}
        </>
      )}
    />
  )
}

/** 手机群信息页的「设备与文件夹」一行。 */
export function GroupFoldersRow({ folderSummary, onOpenFolders }: { folderSummary: ReactNode; onOpenFolders: () => void }) {
  const { t } = useTranslation('messaging')
  return <SettingsNavRow title={t('group.folders.title')} testId="group-settings-devices-folders" value={folderSummary} onClick={onOpenFolders} />
}

/** 手机群信息页的「群公告」,行尾和桌面一样是最新那一条的第一行。 */
export function GroupAnnouncementRow({ chatId, onOpen }: { chatId: string; onOpen: () => void }) {
  const { t } = useTranslation('messaging')
  const latest = useAnnouncementPreview(chatId)
  return <SettingsNavRow title={t('header.announcement')} testId="group-settings-announcement" value={latest && <span className="min-w-0 truncate">{latest}</span>} onClick={onOpen} />
}

export function PhoneChatToolRows({ chatId, hideApps }: { chatId: string; hideApps?: boolean }) {
  const { t } = useTranslation('messaging')
  const anchor = useRef<HTMLDivElement>(null)
  const [appsOpen, setAppsOpen] = useState(false)
  return <>
    <SettingsNavRow title={useChatFolderName()} testId="group-settings-folder" onClick={() => openPanelItem(chatId, folderItem())} />
    <SettingsNavRow title={t('header.searchHistory')} testId="chat-details-search" onClick={() => searchInChat(chatId)} />
    {!hideApps && <>
      <SettingsNavRow rowRef={anchor} title={t('header.apps')} testId="chat-details-apps" onClick={() => setAppsOpen(true)} />
      {appsOpen && <ChatAppsPicker mobile anchor={anchor} chatId={chatId} onOpen={app => openApp(app.extensionId, chatId)} onClose={() => setAppsOpen(false)} />}
    </>}
  </>
}

/**
 * 详情页(第 16 版设计稿 .memb)的群成员块:叠着的头像、「群成员」、人数、「+」(GroupAddMenu)、›;点它进成员页。
 * 和 GroupMembersRow 同一份数据、同一个「+」、同一个去处,只是画法不同。
 */
export function GroupMembersBlock({ chatId, settings, memberIds, total, people, agents, onOpen, topic }: Parameters<typeof GroupMembersRow>[0] & {
  /** People and agents in it; null until the roster is read (then only the total is said). */
  people: number | null; agents: number | null
}) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const contain = (event: MouseEvent | KeyboardEvent) => event.stopPropagation()
  return (
    <div role="button" tabIndex={0} data-testid="group-settings-members" onClick={onOpen}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen() } }}
      className="mb-3 flex h-12 shrink-0 cursor-pointer items-center gap-[10px] rounded-xl bg-[var(--muted)] px-3 text-[length:var(--font-body)]">
      <span className="flex shrink-0 gap-1 @max-[300px]/details:hidden">
        {/* 窄了先让头像:详情页(@container/details)不到 380 只留 3 个,不到 300 不留。 */}
        {memberIds.slice(0, 4).map((id, index) => (
          <span key={id} className={index >= 3 ? 'flex @max-[380px]/details:hidden' : 'flex'}>
            <Avatar name={identitiesById[id]?.display_name ?? ''} avatarUrl={identitiesById[id]?.avatar ?? null} seed={id} size={22} />
          </span>
        ))}
      </span>
      <span className="shrink-0 whitespace-nowrap">{t(topic ? 'group.memberList.titleTopic' : 'group.settings.members')}</span>
      <span className="min-w-0 flex-1 truncate text-[length:var(--font-caption)] text-[var(--muted-fg)]">{topic ? (total === null ? <Unknown className="w-[2ch]" /> : t('groupDetails.people', { count: total }))
        : people !== null && agents !== null ? t('groupDetails.peopleAndAgents', { people: t('groupDetails.people', { count: people }), agents: t('groupDetails.agents', { count: agents }) })
        : total === null ? <Unknown className="w-[2ch]" /> : t('group.settings.memberCount', { count: total })}</span>
      <span className="ms-auto flex shrink-0 items-center" onClick={contain} onKeyDown={contain}>
        {topic ? <TopicAddButton chat={topic} canAdd={topic.status === 'active' && groupInviteAccess(settings).showInvite} labeled />
          : <GroupAddMenu chatId={chatId} canAddMembers={groupInviteAccess(settings).showInvite} labeled />}
      </span>
      <ChevronRight className="-me-[5px] size-3.5 shrink-0 text-[var(--faint-fg)]" />
    </div>
  )
}

/** My private alias for a group: the same field a person's or an agent's card has, as a row of the group's details. */
export function GroupAliasRow({ chat, mobile = false }: { chat: ChatItem; mobile?: boolean }) {
  const { user } = useAuth()
  const { setAlias } = useChatStore('setAlias')
  const save = async (alias: string) => {
    if (!user) throw new Error('An authenticated account is required')
    await updateDisplayAlias(user.id, { kind: 'group', id: chat.id }, alias)
    setAlias({ chatId: chat.id }, alias || null)
  }
  // key: a draft never carries over to the next group.
  return <AliasRow key={chat.id} alias={chat.alias} onSave={save} mobile={mobile} testId="group-alias" />
}

/** My private alias for the other person of a private chat, on that chat's details. A friend or colleague only. */
export function PersonAliasRow({ personId, mobile = false }: { personId: string | null; mobile?: boolean }) {
  const { updateContactAlias } = useContactsStore()
  const person = useAliasTarget(personId)
  if (!person) return null
  return <AliasRow key={person.id} alias={person.alias} onSave={(alias) => updateContactAlias(person.id, alias)} mobile={mobile} testId="dm-alias" />
}

function AliasRow({ alias, onSave, mobile, testId }: { alias: string | null | undefined; onSave: (alias: string) => Promise<void>; mobile: boolean; testId: string }) {
  const { t } = useTranslation('contacts')
  // The row's value in its own look, as wide as its text; the pencil
  // sits where the other rows' chevron does (the input's tint padding takes the gap), so the values end on one edge,
  // and text-end keeps that edge where field-sizing is missing. A label: clicking the pencil edits; on a phone it
  // reaches the row's full tap height.
  const input = (
    <label className={`flex min-w-0 max-w-full cursor-text items-center ${mobile ? '-my-3 w-full justify-end gap-2 py-3' : 'gap-1'}`}>
      <AliasInput data-testid={`${testId}-input`} aria-label={t('profile.alias')} alias={alias} onSave={onSave}
        className={`-mx-1 max-w-full px-1 py-px text-end text-[var(--muted-fg)] [field-sizing:content] ${mobile ? 'gg-room-alias-input text-[length:var(--font-body)] leading-[var(--lh-body)]' : 'text-[length:var(--font-caption)] leading-[var(--lh-caption)]'}`} />
      <Pencil aria-hidden className={`size-3.5 shrink-0 text-[var(--faint-fg)]`} />
    </label>
  )
  return mobile
    ? <SettingsNavRow title={t('profile.alias')} testId={`${testId}-row`} value={input} />
    : <DetailsRow icon={<Tag />} label={t('profile.alias')} testId={`${testId}-row`} end={input} />
}
