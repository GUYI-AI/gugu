import { edition } from '@gugu/edition/renderer'
import { useRosterCells } from '@/lib/rosterChanges'
import { PersonSafetyMenu } from '../safety/PersonSafetyMenu'
import { useIpRegion } from '../safety/useIpRegion'
import { useGroupBot, useMyBot } from '../chat/useGroupBots'
import { BotContactCard } from './BotContactCard'
import { Unknown } from '../ui/Unknown'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
// 手机「伙伴」点一个朋友开的那一页(人 / Agent,#446),和别处也用的返回键、群行、人数。
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import '../../i18n/registerAgentsCatalog'
import { rendererLogger } from '../../lib/log'
import { useContactsStore } from '../../store/contactsContext'
import { agentContactPresentation, useShownAgentContactStatus } from '../contactAgentTone'
import { Pane, PaneHeader } from '../ui/Pane'
import { ListRow } from '../ui/ListRow'
import { IconButton as UiIconButton } from '../ui/IconButton'
import { useBackLayer } from '../ui/sheetStack'
import { BellOff, ChevronLeft, ChevronRight, Power } from '@/lib/icons'
import { useAuth } from '../../store/auth'
import { ActionButton, FieldList, FieldRow } from '../contactsDetailControls'
import { AgentContactStatusMark } from '../AgentContactStatusMark'
import { DetailsHero, DetailsTile } from '../details/DetailsParts'
import { Avatar } from '../Avatar'
import { CopyValue } from '../CopyValue'
import { ContactGroupAvatar, SelectionCheckbox } from './ContactSearch'
import { OwnedAgentNameEditor } from './OwnedAgentNameEditor'
import { hasProfile, type ContactGroupChat, type ContactUser } from '@gugu/core/shared/types/contacts'
import { useAgentDisplayStatus } from '../../hooks/useAgentDisplayStatus'
import { useReadShownProfiles } from '../../hooks/useReadShownProfiles'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { PersonAliasField } from './ContactProfileCard'
import { useGroupMemberships } from './groupMemberships'
import { cn } from '@/lib/cn'
import { chatPublicId, displayName, userPublicId } from '../../lib/contactsListSort'
import { canOpenPrivateChat } from '@/lib/people/privateChat'
import {
  ct, detailBlockClass, detailBodyClass, detailCaptionClass, detailNoticeClass, detailPlaceholderClass,
  formatDateTime, getAgentProjectPath, rowKeyActivate
} from './contactsPanelStyles'

/** 移动壳详情页的返回键:列头 leading 槽,44 触控命中框(#4292);安卓返回键走同一个 onBack。 */
export function PaneBackButton({ label, onBack, phonePage = false }: { label: string; onBack: () => void; phonePage?: boolean }) {
  useBackLayer(onBack)
  return <UiIconButton aria-label={label} onClick={onBack} data-phone-page-back={phonePage ? '' : undefined}><ChevronLeft /></UiIconButton>
}


function CommonGroups({
  own = false,
  contactId,
  onOpenGroupChat
}: {
  /** My own agent: these are the groups it is in, not groups we share. */
  own?: boolean
  contactId: string
  onOpenGroupChat?: (group: ContactGroupChat) => void
}) {
  // My groups whose roster holds the contact (@@@roster-cell): the same rows the contacts list draws.
  const { groupChats } = useContactsStore()
  const memberships = useGroupMemberships(groupChats)
  const groups = memberships.all(contactId)

  return (
    <div className={detailBlockClass}>
      <div className={cn(detailCaptionClass, 'gg-common-groups-label !mb-2')}>{ct(own ? 'commonGroups.ownTitle' : 'commonGroups.title')}</div>
      {groups.length === 0 ? (
        <div className={detailCaptionClass}>
          {memberships.state === 'ready' ? ct('commonGroups.empty') : <RosterNotice state={memberships.state} />}
        </div>
      ) : (
        <div>
          {groups.map((group) => (
            <GroupChatRow
              key={group.id}
              group={group}
              onSelect={() => onOpenGroupChat?.(group)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function GuguNumberRow({ contact }: { contact: ContactUser }) {
  const number = userPublicId(contact)
  return (
    <FieldRow
      label={ct('common.guguNumber')}
      value={number ? <CopyValue value={number} message={ct('common.copiedGuguNumber')} /> : ct('common.unassigned')}
    />
  )
}

function HumanDetail({
  contact,
  onSwitchToChat,
  onOpenGroupChat,
}: {
  contact: ContactUser
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
}) {
  const name = displayName(contact)
  const bio = hasProfile(contact) ? contact.bio : null
  const region = useIpRegion(contact.id)
  const { ProfileLines } = edition.directory

  return (
    <>
      <DetailsHero
        avatar={<Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size="lg" isAgent={false} />}
        name={<h2 className="line-clamp-2 text-center [overflow-wrap:anywhere]">{name}</h2>}
        sub={contact.alias ? <>{ct('profile.originalName')} {contact.display_name}</> : undefined}
      />

      <div className="!mt-4 flex flex-wrap gap-2 gg-directory-profile-actions">
        <ActionButton
          label={ct('common.sendMessage')} testId={AUTOMATION_TEST_IDS.contactsDetailSendMessageButton}
          onClick={() => onSwitchToChat?.(contact)}
        />
      </div>

      <FieldList className={cn(detailBlockClass, 'gg-directory-profile-fields')}>
        <GuguNumberRow contact={contact} />
        <PersonAliasField contact={contact} />
        {contact.email ? <FieldRow label={ct('profile.email')} value={contact.email} /> : null}
        {bio ? <FieldRow label={ct('profile.bio')} value={bio} /> : null}
        {region ? <FieldRow label={region.label} value={region.value} /> : null}
        {ProfileLines ? <ProfileLines key={contact.id} id={contact.id} Line={FieldRow} /> : null}
      </FieldList>

      <CommonGroups
        contactId={contact.id}
        onOpenGroupChat={onOpenGroupChat}
      />
    </>
  )
}

/** gugu-dev#2745 The viewer's own group bot opens as a bot: no device, presence, sharing or work directory. */
function AgentDetail(props: Parameters<typeof AgentDetailPage>[0]) {
  const bot = useMyBot(props.contact.id)
  return bot ? <BotContactCard contact={props.contact} bot={bot} /> : <AgentDetailPage {...props} />
}

function AgentDetailPage({
  contact,
  onSwitchToChat,
  onOpenGroupChat,
  onSetAgentDesiredStatus,
  commonGroup,
}: {
  contact: ContactUser
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
  onSetAgentDesiredStatus: (agentId: string, desiredStatus: 'online' | 'offline') => Promise<void>
  commonGroup: ContactGroupChat | null
}) {
  const shownName = useShownAgentName({ name: contact.display_name, createdAt: contact.created_at ?? undefined })

  const { user } = useAuth()
  const { t: tAgents } = useTranslation('agents')
  const { status, presence } = useAgentDisplayStatus(contact.id)
  const { tone: statusTone, label: statusLabel } = useShownAgentContactStatus(contact.id, status, presence.presentation) // #7199
  // Not read yet = null: what it would say is left out, and so are the two switches that write its opposite.
  const profile = hasProfile(contact) ? contact : null
  const desiredStatus = profile?.desired_status === 'offline' ? 'offline' : 'online'
  const isOwned = Boolean(user?.id && contact.owner_user_id === user.id)
  const sourceText = isOwned ? ct('profile.ownedSource') : contact.owner_user_id ? ct('profile.otherOwnerSource') : ct('common.unknown')
  const [desiredStatusSaving, setDesiredStatusSaving] = useState(false)
  const [desiredStatusFailed, setDesiredStatusFailed] = useState(false)
  const { allowsLiveActions } = agentContactPresentation(status)
  const openable = canOpenPrivateChat(contact, user?.id)
  const canOpenCommonGroup = Boolean(!openable && commonGroup && onOpenGroupChat)
  const { ProfileLines } = edition.directory
  const toggleDesiredStatus = async () => {
    if (!profile || !isOwned || !allowsLiveActions || desiredStatusSaving) return
    setDesiredStatusSaving(true)
    setDesiredStatusFailed(false)
    try {
      const next = desiredStatus === 'offline' ? 'online' : 'offline'
      await onSetAgentDesiredStatus(contact.id, next)
    } catch (error) {
      rendererLogger('agents/pause').error({ error }, 'pause agent failed')
      setDesiredStatusFailed(true)
    } finally {
      setDesiredStatusSaving(false)
    }
  }

  return (
    <>
      <DetailsHero
        avatar={<Avatar name={shownName} avatarUrl={contact.avatar} seed={contact.id} size="lg" isAgent />}
        name={<OwnedAgentNameEditor key={contact.id} agentId={contact.id} name={contact.display_name} ownerUserId={contact.owner_user_id} status={status} className="text-center"><h2>{shownName}</h2></OwnedAgentNameEditor>}
        sub={statusTone && statusLabel ? <span data-agent-status-surface="contact-detail" data-agent-id={contact.id} className="flex items-center gap-[6px]"><AgentContactStatusMark tone={statusTone} />{statusLabel}</span> : undefined}
      />
      {profile?.bio ? <p className="-mt-2 mb-[18px] text-center text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--muted-fg)] [text-wrap:balance]">{profile.bio}</p> : null}

      {(allowsLiveActions && openable) || canOpenCommonGroup ? <div className="!mt-4 flex flex-wrap gap-2 gg-directory-profile-actions">
        {allowsLiveActions && openable ? <ActionButton
          label={ct('common.sendMessage')} testId={AUTOMATION_TEST_IDS.contactsDetailSendMessageButton}
          onClick={() => onSwitchToChat?.(contact)}
        /> : null}
        {!openable && commonGroup && onOpenGroupChat ? (
          <ActionButton
            label={ct('commonGroups.open')}
            onClick={() => onOpenGroupChat?.(commonGroup)}
          />
        ) : null}
        {isOwned && profile ? <div className="grid w-full"><DetailsTile
          icon={<Power size={15} />}
          label={desiredStatusSaving ? ct('profile.saving') : desiredStatus === 'offline' ? ct('profile.setOnline') : ct('profile.setOffline')}
          disabled={desiredStatusSaving} onClick={toggleDesiredStatus}
        /></div> : null}
      </div> : null}

      {desiredStatusFailed && <div role="alert" className={cn(detailNoticeClass, 'text-[var(--danger-fg)]')}>
        {tAgents('settings.profile.pauseFailed')}
      </div>}

      <FieldList className={cn(detailBlockClass, 'gg-directory-profile-fields')}>
        <GuguNumberRow contact={contact} />
        {allowsLiveActions && profile ? <FieldRow label={ct('profile.desiredStatus')} value={desiredStatus === 'offline' ? ct('profile.manualOffline') : ct('profile.online')} /> : null}
        <FieldRow label={ct('profile.source')} value={sourceText} />
        <FieldRow label={ct('profile.createdAt')} value={formatDateTime(contact.created_at)} />
        {profile ? <FieldRow label={ct('profile.projectPath')} value={getAgentProjectPath(profile) ?? ct('profile.unconfigured')} /> : null}
        {contact.email ? <FieldRow label={ct('profile.email')} value={contact.email} /> : null}
        {ProfileLines ? <ProfileLines key={contact.id} id={contact.id} Line={FieldRow} /> : null}
      </FieldList>
      <CommonGroups
        own={isOwned}
        contactId={contact.id}
        onOpenGroupChat={onOpenGroupChat}
      />
    </>
  )
}

// The page says whose profile it is under the face; its header says what the page is.
function headerTitle(contact: ContactUser | null, name: string) {
  if (!contact) return name
  return ct(contact.type === 'agent' ? 'profile.agentProfile' : 'profile.personProfile')
}

export function ContactDetail({
  contact,
  groupChats,
  onBack,
  onSwitchToChat,
  onOpenGroupChat,
  onSetAgentDesiredStatus,
}: {
  contact: ContactUser | null
  groupChats: ContactGroupChat[]
  onBack: () => void
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
  onSetAgentDesiredStatus: (agentId: string, desiredStatus: 'online' | 'offline') => Promise<void>
}) {
  const shownName = useShownAgentName({ name: contact ? displayName(contact) : ct('panel.contactDetail'), createdAt: contact?.type === 'agent' ? contact.created_at ?? undefined : undefined })
  const title = headerTitle(contact, shownName)

  const { user } = useAuth()
  const memberships = useGroupMemberships(groupChats)
  const commonAgentGroup = contact?.type === 'agent' ? memberships.first(contact.id) : null
  const othersAgent = contact?.type === 'agent' && contact.owner_user_id !== user?.id
  // Somebody else's agent: nothing tells me when its profile changes, so its page reads it as it opens (@@@profile-read-on-show),
  // and the bots of a group we share say whether it is a bot (gugu-dev#2745: a bot draws no presence).
  useReadShownProfiles(othersAgent ? [contact.id] : [])
  useGroupBot(othersAgent ? commonAgentGroup?.id : null, contact?.id)
  return (
    <Pane paneRole="detail" mobile data-phone-directory-profile="">
      {/* @@@1238-top 详情列头与会话头同高同线(--pane-header-h),标题走 PaneHeader 的字阶。 */}
      <PaneHeader
        data-phone-header-row=""
        mobile
        title={title}
        leading={<PaneBackButton label={ct('panel.backToContactList')} onBack={onBack} phonePage />}
        actions={contact ? <PersonSafetyMenu person={{ id: contact.id, name: displayName(contact), ownerUserId: contact.owner_user_id }} /> : undefined}
      />

      {contact ? (
        <div className={cn(detailBodyClass, '!px-5 !pt-2')}>
          {contact.type === 'agent' ? (
            <AgentDetail
              contact={contact}
              onSwitchToChat={onSwitchToChat}
              onOpenGroupChat={onOpenGroupChat}
              onSetAgentDesiredStatus={onSetAgentDesiredStatus}
              commonGroup={commonAgentGroup ?? null}
            />
          ) : (
            <HumanDetail
              contact={contact}
              onSwitchToChat={onSwitchToChat}
              onOpenGroupChat={onOpenGroupChat}
            />
          )}
        </div>
      ) : (
        <div className={detailPlaceholderClass}>{ct('panel.selectContactDetail')}</div>
      )}
    </Pane>
  )
}

function RosterNotice({ state }: { state: 'unknown' | 'error' }) {
  return state === 'error' ? <span role="alert">{ct('common.loadFailed')}</span> : <Unknown />
}

export function GroupMemberCount({ id }: { id: string }) {
  const room = useRosterCells([id])[id]
  if (room === null) return null
  return room && room !== 'error' ? ct('groupDetail.memberCount', { count: room.seats.length }) : <RosterNotice state={room ?? 'unknown'} />
}

export function GroupChatRow({
  group,
  onSelect,
  detail,
  checked,
  className = 'gg-directory-group-row',
  avatarSize = 'sm',
}: {
  group: ContactGroupChat
  onSelect: () => void
  /** The second line, in place of the group's number and size; such a row ends with nothing of its own. */
  detail?: ReactNode
  /** Given, the row is one choice of several: a check circle at its end. */
  checked?: boolean
  className?: string
  avatarSize?: 'sm' | number
}) {
  const publicId = chatPublicId(group)
  const mutedLabel = ct('groupDetail.muted')
  return (
    <ListRow
      role={checked === undefined ? 'button' : 'checkbox'}
      aria-checked={checked}
      tabIndex={0}
      data-common-group-card={group.id}
      className={className}
      leading={<ContactGroupAvatar group={group} size={avatarSize} />}
      title={groupDisplayName(group)}
      subtitle={detail ?? (
        <>
          {publicId ? `${ct('groupInvite.groupNumber', { number: publicId })} ` : ''}
          <GroupMemberCount id={group.id} />
        </>
      )}
      trailing={checked !== undefined ? <SelectionCheckbox checked={checked} /> : detail !== undefined ? undefined : (
        <span className="flex items-center gap-2 text-[var(--muted-fg)]">
          {group.is_muted ? (
            <span aria-label={mutedLabel} title={mutedLabel} className="flex text-[var(--muted-fg)]">
              <BellOff size={14} strokeWidth={1.8} aria-hidden="true" />
            </span>
          ) : null}
          <ChevronRight size={16} aria-hidden="true" />
        </span>
      )}
      onClick={onSelect}
      onKeyDown={rowKeyActivate(onSelect)}
    />
  )
}
