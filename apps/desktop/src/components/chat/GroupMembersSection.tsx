import { CN_BUILD } from '@gugu/core/shared/region'
import { openReport } from '@/lib/safety'
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useMobileShell } from '../../hooks/useMobileShell'
import type { ChatItem, GroupCollabSnapshot, NotificationLevel } from '@gugu/core/shared/types/chat'
import { GroupAliasRow, GroupAnnouncementRow, GroupChatFolderRow, GroupFoldersAndBotsRows, GroupMembersRow } from './GroupInfoRows'
import { GroupHeader } from './GroupHeader'
import { GroupDetailsMain } from './GroupDetailsMain'
import { GroupSidePages } from './GroupSidePages'
import { useGroupFolderDetails } from './useGroupFolderDetails'
import { GroupTextSettings } from './GroupTextSettings'
import { Button } from '../ui/Button'
import { useUnifiedMembers } from './useUnifiedMembers'
import { chatService } from '../../lib/chat'
import { messageForUser } from '@/lib/userFacingError'
import { PhoneChatDetails } from './ChatManagementActions'
import { GroupManagePages } from './GroupManagePages'
import { MemberListPanel, type MemberListPanelProps } from './MemberListPanel'
import { AnnouncementDrawer } from './AnnouncementDrawer'
import { firstLine, groupRoleRevision, useGroupChatSettings, type GroupChatSettingsState } from './useGroupChatSettings'
import { isBotPage, isManagePage, useSettingsPages, type OpenablePage } from './useSettingsPages'
import { SettingsNavRow, SettingsPageFrame, SettingsPageHead } from './groupSettingsUi'
import {
  settingsBodyStyle,
  settingsDangerRowStyle, managementSettingsDangerRowStyle,
  settingsErrorStyle,
  settingsMobileBodyStyle,
  settingsSectionLabelStyle,
} from './groupSettingsStyles'
import { ReadFailed } from '@/components/ui/ReadFailed'

// @@@6418 群聊设置 = 一个页面栈(useSettingsPages):成员、公告、群管理、规则、描述各是一页。

const confirmStyle: CSSProperties = { marginTop: 20 }
const confirmTextStyle: CSSProperties = { fontSize: 'var(--font-body)', color: 'var(--text-secondary)', margin: '0 0 8px' }
const confirmActionsStyle: CSSProperties = { display: 'flex', gap: 8 }
const confirmButtonStyle: CSSProperties = { flex: 1 }

interface GroupMembersSectionProps {
  chat: ChatItem
  /** Opened at the members' list or the announcement (the info tab's members button): no way back into the first page. */
  initialPage?: OpenablePage
  /** Which open of the info tab this is (its `at`): its walked pages are kept for it (useDetailsPages). */
  opening: number | undefined
  snapshot: GroupCollabSnapshot | null
  settingsState?: GroupChatSettingsState
  snapshotError?: MemberListPanelProps['error']
  currentUserId: string | null
  onReload: () => Promise<void>
  onClose: () => void
  /** 可能是 async —— await 它,失败才进得了错误行(#1730)。缺省走 chatService.removeGroupMember。 */
  onLeaveGroup?: () => void | Promise<void>
  /** 群主解散;同样 await(#1731)。 */
  onDissolveGroup?: () => void | Promise<void>
  onOpenUserChat?: MemberListPanelProps['onOpenUserChat']
  onWhisper?: MemberListPanelProps['onWhisper']
  onSetNotificationLevel: (level: NotificationLevel) => Promise<void>
  onTogglePinned: (pinned: boolean) => Promise<void>
}

export function GroupMembersSection({
  chat,
  initialPage,
  opening,
  snapshot,
  snapshotError,
  settingsState,
  currentUserId,
  onReload,
  onClose,
  onLeaveGroup,
  onDissolveGroup,
  onOpenUserChat,
  onWhisper,
  onSetNotificationLevel,
  onTogglePinned,
}: GroupMembersSectionProps) {
  const chatId = chat.id
  const { t } = useTranslation('messaging')
  const mobileShell = useMobileShell()
  const { page, push, pop, canPop, attachScroll } = useSettingsPages(chatId, initialPage ?? 'main', opening)

  const ownSettings = useGroupChatSettings(settingsState ? null : chatId, groupRoleRevision(snapshot, currentUserId))
  const { settings, error: settingsError, retryRead, setError: setSettingsError, update, setAvatarUrl } = settingsState ?? ownSettings
  // A shared hook outlives this panel: opening the panel reads again (ownSettings has just read on its own mount).
  const reloadShared = settingsState?.reload
  useEffect(() => { reloadShared?.() }, [reloadShared])
  const viewerRole = settings?.my_role ?? null
  const viewerIsManager = settings?.can_manage === true

  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmExit, setConfirmExit] = useState(false)
  // 成员行的「+」:进成员页时选人页已经开着(成员页自己那一个)。

  const unifiedMembers = useUnifiedMembers(snapshot)
  const totalMembers = snapshot ? snapshot.humans.length + snapshot.agents.length : null

  // @@@2070 群名就地编辑:只写 name。写失败要抛给 GroupNameInlineEdit —— 它据此留在编辑态并标出失败,
  // ❌ 当作改好了把输入框关掉(原因已由 update 放进错误行)。
  const handleRename = useCallback(async (next: string) => {
    if (!(await update({ name: next }))) throw new Error('group rename failed')
  }, [update])

  // #1730/#1731 离开/解散都 await 回调,失败进错误行;busy 防双击并发。确认改为抽屉内确认(与单聊清空同一形态)。
  const handleExit = useCallback(async () => {
    if (busy || !currentUserId || !settings) return
    setBusy(true)
    setActionError(null)
    try {
      if (viewerRole === 'owner') {
        await onDissolveGroup?.()
      } else if (onLeaveGroup) {
        await onLeaveGroup()
      } else {
        await chatService.removeGroupMember(chatId, currentUserId)
        await onReload()
      }
      setConfirmExit(false)
    } catch (err) {
      setActionError(messageForUser(err))
    } finally {
      setBusy(false)
    }
  }, [busy, chatId, currentUserId, onDissolveGroup, onLeaveGroup, onReload, settings, viewerRole])

  const { draft, setDraft, openTextPage, saveTextPage } = useGroupTextDraft({ page, settings, setSettingsError, push, pop, update })

  const folders = useGroupFolderDetails({ chatId, page, push, t })
  const { errorLine, bodyStyle, canExit, groupName, subHead } = groupSettingsPresentation({
    actionError: folders.error ?? actionError,
    settingsError, retryRead, mobileShell, settings, viewerRole, onDissolveGroup, chat, canPop, pop, onClose,
  })
  let content: ReactNode
  if (page === 'members') {
    content = <MemberListPanel settingsState={settingsState ?? ownSettings} chatId={chatId} chatKind="group" chatName={chat.alias?.trim() || groupName} snapshot={snapshot} error={snapshotError} onReload={onReload} onOpenUserChat={onOpenUserChat} onWhisper={onWhisper} head={subHead} />
  } else if (page === 'announcement') {
    content = <AnnouncementDrawer chatId={chatId} isAdmin={viewerIsManager} head={subHead} />
  } else if (page === 'folders' || isBotPage(page)) { // 设备与文件夹、机器人(gugu-dev#2745)
    content = <GroupSidePages page={page} chatId={chatId} groupName={chat.alias?.trim() || groupName} snapshot={snapshot} viewer={{ id: currentUserId, canManage: viewerIsManager }}
      readOnly={mobileShell} folders={folders} head={subHead} bodyStyle={bodyStyle} errorLine={errorLine} push={push} pop={pop} />
  } else if (isManagePage(page) && settings) { // 群管理与它下面的 Webhook 页(#3934)
    content = <GroupManagePages scrollRef={mobileShell ? attachScroll : undefined} page={page} chatId={chatId} settings={settings} members={unifiedMembers} totalMembers={totalMembers} onUpdate={update} head={subHead} bodyStyle={bodyStyle} errorLine={errorLine} push={push} pop={pop} />
  } else if (page === 'rules' || page === 'description') {
    content = <GroupTextSettings page={page} settings={settings} subHead={subHead} viewerIsManager={viewerIsManager} saveTextPage={saveTextPage} bodyStyle={bodyStyle} draft={draft} setDraft={setDraft} errorLine={errorLine} />
  } else {
    content = renderGroupMainSettings({
      scrollRef: attachScroll, t, onClose, chat, groupName, settings, snapshot, unifiedMembers, setAvatarUrl,
      setActionError, handleRename, chatId, totalMembers, push, openTextPage, viewerIsManager,
      onSetNotificationLevel, onTogglePinned, canExit, confirmExit,
      viewerRole, busy, handleExit, setConfirmExit, mobileShell, errorLine, folderSummary: folders.summary, openFolders: folders.open,
    })
  }

  return <SettingsPageFrame page={page}>{content}</SettingsPageFrame>
}

interface GroupExitView {
  canExit: boolean
  confirmExit: boolean
  viewerRole: NonNullable<GroupChatSettingsState['settings']>['my_role'] | null
  busy: boolean
  handleExit: () => Promise<void>
  setConfirmExit: (value: boolean) => void
  mobileShell: boolean
  t: TFunction<'messaging'>
}

function renderGroupMainSettings({
  scrollRef, t, onClose, chat, groupName, settings, snapshot, unifiedMembers, setAvatarUrl,
  setActionError, handleRename, chatId, totalMembers, push, openTextPage, viewerIsManager,
  onSetNotificationLevel, onTogglePinned, canExit, confirmExit,
  viewerRole, busy, handleExit, setConfirmExit, mobileShell, errorLine, folderSummary, openFolders,
}: Pick<GroupMembersSectionProps, 'chat' | 'snapshot' | 'onClose' | 'onSetNotificationLevel' | 'onTogglePinned'> & GroupExitView & {
  scrollRef: ReturnType<typeof useSettingsPages>['attachScroll']
  groupName: string | null
  settings: GroupChatSettingsState['settings']
  unifiedMembers: ReturnType<typeof useUnifiedMembers>
  setAvatarUrl: GroupChatSettingsState['setAvatarUrl']
  setActionError: (value: string | null) => void
  handleRename: (next: string) => Promise<void>
  chatId: string
  totalMembers: number | null
  push: ReturnType<typeof useSettingsPages>['push']
  openTextPage: (next: 'rules' | 'description') => void
  folderSummary: ReactNode
  openFolders: () => void
  viewerIsManager: boolean
  errorLine: ReactNode
}) {
  if (!mobileShell) { // Desktop uses the Details tab. The mobile settings page closes from its own header.
    return <GroupDetailsMain chat={chat} name={groupName} settings={settings} manager={viewerIsManager} memberIds={unifiedMembers.map((member) => member.id)} total={totalMembers} people={snapshot ? snapshot.humans.length : null} agents={snapshot ? snapshot.agents.length : null} setAvatarUrl={setAvatarUrl} onAvatarError={setActionError} onRename={handleRename} onOpenPage={push} onOpenText={openTextPage} onOpenFolders={openFolders} folderSummary={folderSummary} onClose={onClose} onSetNotificationLevel={onSetNotificationLevel} onTogglePinned={onTogglePinned} exit={canExit ? { owner: viewerRole === 'owner', busy, confirming: confirmExit, setConfirming: setConfirmExit, run: () => { void handleExit() } } : null} errorLine={errorLine} />
  }
  return (
    <PhoneChatDetails activeChat={chat} onClose={onClose} scrollRef={scrollRef}
      onSetNotificationLevel={onSetNotificationLevel} onTogglePinned={onTogglePinned}
      footer={<>
        {canExit ? <div className="gg-room-section-heading" style={settingsSectionLabelStyle}>{t('group.settings.sectionDanger')}</div> : null}
        {renderGroupExit({ canExit, confirmExit, viewerRole, busy, handleExit, setConfirmExit, mobileShell, t })}
        {errorLine}
      </>}>
      <GroupHeader chat={chat} name={groupName} settings={settings} agents={snapshot ? snapshot.agents.length : null}
        memberIds={unifiedMembers.map((member) => member.id)} setAvatarUrl={setAvatarUrl} onAvatarError={setActionError} onRename={handleRename} />

      <GroupMembersRow chatId={chatId} settings={settings} memberIds={unifiedMembers.map((member) => member.id)} total={totalMembers} onOpen={() => push('members')} />
      <GroupChatFolderRow chatId={chatId} />
      <GroupAnnouncementRow chatId={chatId} onOpen={() => push('announcement')} />
      <SettingsNavRow title={t('group.settings.rules')} testId="group-settings-rules" value={settings ? firstLine(settings.group_prompt) ?? t('group.settings.rulesUnset') : undefined} onClick={() => openTextPage('rules')} />
      <GroupFoldersAndBotsRows chatId={chatId} folderSummary={folderSummary} onOpenFolders={openFolders} onOpenBots={() => push('bots')} />
      <SettingsNavRow title={t('group.settings.description')} testId="group-settings-description" value={settings ? firstLine(settings.description) ?? t('group.settings.descriptionUnset') : undefined} onClick={() => openTextPage('description')} />
      <GroupAliasRow mobile chat={chat} />
      {viewerIsManager && settings ? (
        <SettingsNavRow title={t('group.settings.manage')} testId="group-settings-manage" onClick={() => push('manage')} />
      ) : null}
      {CN_BUILD && viewerRole && viewerRole !== 'owner' ? <SettingsNavRow title={t('safety.reportGroup')} testId="group-settings-report"
        onClick={() => openReport({ kind: 'group', id: chat.id, name: groupName ?? '' })} /> : null}
    </PhoneChatDetails>
  )
}

function renderGroupExit({
  canExit, confirmExit, viewerRole, busy, handleExit, setConfirmExit, mobileShell, t,
}: GroupExitView) {
  return canExit ? (
  confirmExit ? (
    <div style={confirmStyle}>
      <p style={confirmTextStyle}>{viewerRole === 'owner' ? t('group.settings.dissolveConfirm') : t('group.settings.leaveConfirm')}</p>
      <div style={confirmActionsStyle}>
        <Button variant="danger" size="sm" disabled={busy} style={confirmButtonStyle} onClick={() => { void handleExit() }}>
          {viewerRole === 'owner' ? t('group.settings.dissolve') : t('group.settings.leave')}
        </Button>
        <Button variant="secondary" size="sm" disabled={busy} style={confirmButtonStyle} onClick={() => setConfirmExit(false)}>{t('common.cancel')}</Button>
      </div>
    </div>
  ) : (
    <Button variant="ghost" data-testid="group-settings-exit" className="gg-row w-full border-0 leading-[var(--lh-body)]" style={mobileShell ? managementSettingsDangerRowStyle : settingsDangerRowStyle} onClick={() => setConfirmExit(true)}>
      {viewerRole === 'owner' ? t('group.settings.dissolve') : t('group.settings.leave')}
    </Button>
  )
) : null
}

function useGroupTextDraft({
  page, settings, setSettingsError, push, pop, update,
}: Pick<ReturnType<typeof useSettingsPages>, 'page' | 'push' | 'pop'> &
  Pick<GroupChatSettingsState, 'settings' | 'update'> & { setSettingsError: GroupChatSettingsState['setError'] }) {
  const [draft, setDraft] = useState('')
  const openTextPage = useCallback((next: 'rules' | 'description') => {
    // 设置还没读到时不进编辑页:草稿会从空串起步,点「完成」就把库里原有的规则/描述清掉。
    if (!settings) return
    setSettingsError(null)
    setDraft((next === 'rules' ? settings.group_prompt : settings.description) ?? '')
    push(next)
  }, [push, setSettingsError, settings])

  const saveTextPage = useCallback(async () => {
    const value = draft.trim() || null
    const ok = await update(page === 'rules' ? { group_prompt: value } : { description: value })
    if (ok) pop()
  }, [draft, page, pop, update])
  return { draft, setDraft, openTextPage, saveTextPage }
}

function groupSettingsPresentation({
  actionError, settingsError, retryRead, mobileShell, settings, viewerRole, onDissolveGroup, chat, canPop, pop, onClose,
}: Pick<ReturnType<typeof useSettingsPages>, 'canPop' | 'pop'> &
  Pick<GroupMembersSectionProps, 'onDissolveGroup' | 'chat' | 'onClose'> & {
  actionError: string | null
  settingsError: GroupChatSettingsState['error']
  retryRead?: () => void
  mobileShell: boolean
  settings: GroupChatSettingsState['settings']
  viewerRole: GroupExitView['viewerRole']
}) {
  const error = actionError ?? settingsError
  const errorLine = !error ? null : !actionError && retryRead ? <ReadFailed kind="block" message={error} onRetry={retryRead} />
    : <div role="alert" style={settingsErrorStyle}>{error}</div>
  const bodyStyle = mobileShell ? settingsMobileBodyStyle : settingsBodyStyle
  const canExit = !!settings && (viewerRole !== 'owner' || Boolean(onDissolveGroup))
  const groupName = settings?.name ?? chat.name ?? null

  const subHead = (title: ReactNode, action?: ReactNode) => <SettingsPageHead title={title} action={action} onBack={canPop ? pop : undefined} onClose={mobileShell ? onClose : undefined} mobile={mobileShell} />
  return { errorLine, bodyStyle, canExit, groupName, subHead }
}
