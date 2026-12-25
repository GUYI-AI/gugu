import { CN_BUILD } from '@gugu/core/shared/region'
import { openReport } from '@/lib/safety'
import { ShieldAlert } from '@/lib/icons'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem, GroupChatSettings, NotificationLevel } from '@gugu/core/shared/types/chat'
import { BookOpen, FileText, Info, LogOut, Monitor, Shield } from '@/lib/icons'
import { DetailsGroupTitle, DetailsList, DetailsPage, DetailsRow } from '../details/DetailsParts'
import { Button } from '../ui/Button'
import { ChatDetailsQuickActions } from './ChatDetailsQuickActions'
import { ChatManagementActions } from './ChatManagementActions'
import { GroupHeader } from './GroupHeader'
import { GroupAliasRow, GroupBotsRow, GroupMembersBlock } from './GroupInfoRows'
import { useAnnouncementPreview } from './useAnnouncementPreview'
import { firstLine } from './useGroupChatSettings'

interface GroupDetailsMainProps {
  chat: ChatItem
  name: string | null
  settings: GroupChatSettings | null
  manager: boolean
  memberIds: readonly string[]
  total: number | null
  /** People and agents in it (the roster); null until it is read. */
  people: number | null
  agents: number | null
  setAvatarUrl: (url: string | null) => void
  onAvatarError: (error: string | null) => void
  onRename: (name: string) => Promise<void>
  onOpenPage: (page: 'members' | 'announcement' | 'manage' | 'bots') => void
  onOpenFolders: () => void
  folderSummary: ReactNode
  onOpenText: (page: 'rules' | 'description') => void
  onClose: () => void
  onSetNotificationLevel: (level: NotificationLevel) => Promise<void>
  onTogglePinned: (pinned: boolean) => Promise<void>
  /** null: this viewer can neither leave nor dissolve it. */
  exit: { owner: boolean; busy: boolean; confirming: boolean; setConfirming: (on: boolean) => void; run: () => void } | null
  errorLine: ReactNode
}

/**
 * 群的「详情」首页,照第 16 版设计稿:群头像(管理员点了换、拖图片换)+ 群名(点了改);群成员块;四格快捷操作;
 * 公告 / 协作规则 / 群描述 / 我的备注 / 群管理;「聊天」一组(通知三档、置顶、清空);最后红色的退出 / 解散。每一项都是原来那一页的同一个
 * 动作(GroupMembersSection 把它们交进来),这里只管画法。手机的群信息页照旧。
 */
export function GroupDetailsMain(props: GroupDetailsMainProps) {
  const { chat, name, settings, memberIds, total, exit } = props
  const { t } = useTranslation('messaging')
  const latestAnnouncement = useAnnouncementPreview(chat.id)
  return (
    <DetailsPage testId="group-details">
      <GroupHeader chat={chat} name={name} settings={settings} agents={props.agents} memberIds={memberIds}
        setAvatarUrl={props.setAvatarUrl} onAvatarError={props.onAvatarError} onRename={props.onRename} />
      <GroupMembersBlock chatId={chat.id} settings={settings} memberIds={memberIds} total={total} people={props.people} agents={props.agents} onOpen={() => props.onOpenPage('members')} />
      <ChatDetailsQuickActions chatId={chat.id} kind={chat.kind} />
      <DetailsList>
        <DetailsRow icon={<FileText />} label={t('header.announcement')} testId="group-settings-announcement" chevron onClick={() => props.onOpenPage('announcement')}
          end={latestAnnouncement} />
        <DetailsRow icon={<BookOpen />} label={t('group.settings.rules')} testId="group-settings-rules" chevron onClick={() => props.onOpenText('rules')}
          end={settings ? firstLine(settings.group_prompt) ?? t('group.settings.rulesUnset') : undefined} />
        <DetailsRow icon={<Monitor />} label={t('group.folders.title')} testId="group-settings-devices-folders" chevron
          end={props.folderSummary} onClick={props.onOpenFolders} />
        <GroupBotsRow chatId={chat.id} onOpen={() => props.onOpenPage('bots')} />
        <DetailsRow icon={<Info />} label={t('group.settings.description')} testId="group-settings-description" chevron onClick={() => props.onOpenText('description')}
          end={settings ? firstLine(settings.description) ?? t('group.settings.descriptionUnset') : undefined} />
        <GroupAliasRow chat={chat} />
        {props.manager && settings ? <DetailsRow icon={<Shield />} label={t('group.settings.manage')} testId="group-settings-manage" chevron onClick={() => props.onOpenPage('manage')} /> : null}
      </DetailsList>
      <DetailsGroupTitle>{t('group.settings.sectionChat')}</DetailsGroupTitle>
      <ChatManagementActions activeChat={chat} appearance="details"
        onSetNotificationLevel={props.onSetNotificationLevel} onTogglePinned={props.onTogglePinned} />
      {CN_BUILD && settings && settings.my_role !== 'owner' ? <DetailsRow icon={<ShieldAlert />} label={t('safety.reportGroup')} testId="group-settings-report"
        onClick={() => openReport({ kind: 'group', id: chat.id, name: name ?? '' })} /> : null}
      {exit ? exit.confirming ? (
        <div className="mt-2">
          <p className="mb-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{exit.owner ? t('group.settings.dissolveConfirm') : t('group.settings.leaveConfirm')}</p>
          <div className="flex gap-2">
            <Button variant="danger" size="sm" disabled={exit.busy} className="flex-1" onClick={exit.run}>{exit.owner ? t('group.settings.dissolve') : t('group.settings.leave')}</Button>
            <Button variant="secondary" size="sm" disabled={exit.busy} className="flex-1" onClick={() => exit.setConfirming(false)}>{t('common.cancel')}</Button>
          </div>
        </div>
      ) : <DetailsRow icon={<LogOut />} label={exit.owner ? t('group.settings.dissolve') : t('group.settings.leave')} testId="group-settings-exit" danger onClick={() => exit.setConfirming(true)} /> : null}
      {props.errorLine}
    </DetailsPage>
  )
}
