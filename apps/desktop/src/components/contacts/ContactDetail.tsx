import { useRosterCells } from '@/lib/rosterChanges'
import { useGroupBot, useMyBot } from '../chat/useGroupBots'
import { BotContactCard } from './BotContactCard'
import { Unknown } from '../ui/Unknown'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
// 联系人详情(人 / Agent)和它用到的几块:原样从 ContactsPanel.tsx 搬出(那个文件行数冻结、只减不增),
// 手机「伙伴」点一个朋友也开这一页(#446)。
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import '../../i18n/registerAgentsCatalog'
import { commitManualAgentDesiredStatus } from '../../lib/manualAgentDesiredStatus'
import { rendererLogger } from '../../lib/log'
import { useContactsStore } from '../../store/contactsContext'
import { agentContactPresentation, useShownAgentContactStatus } from '../contactAgentTone'
import { Pane, PaneHeader } from '../ui/Pane'
import { ListRow } from '../ui/ListRow'
import { IconButton as UiIconButton } from '../ui/IconButton'
import { useBackLayer } from '../ui/sheetStack'
import { Chip } from '../ui/Chip'
import { BellOff, ChevronLeft, ChevronRight, Eye, EyeOff, Mail, MessageCircle, Power, SquareTerminal, UserPlus } from '@/lib/icons'
import { useAuth } from '../../store/auth'
import { ActionButton, AgentContactStatusChip, FieldList, FieldRow } from '../contactsDetailControls'
import { AgentContactStatusMark } from '../AgentContactStatusMark'
import { DetailsHero, DetailsTile } from '../details/DetailsParts'
import { Avatar } from '../Avatar'
import { CopyValue } from '../CopyValue'
import { ContactGroupAvatar } from './ContactSearch'
import { OwnedAgentNameEditor } from './OwnedAgentNameEditor'
import { hasProfile, type ContactGroupChat, type ContactUser } from '@gugu/core/shared/types/contacts'
import { useAgentDisplayStatus } from '../../hooks/useAgentDisplayStatus'
import { useReadShownProfiles } from '../../hooks/useReadShownProfiles'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { platform } from '../../platform'
import { PersonAliasField } from './ContactProfileCard'
import { CN_BUILD } from '@gugu/core/shared/region'
import { useIsBlocked } from '@/lib/safety'
import { ContactSafetyActions } from '../safety/SafetyActions'
import { useIpRegionField } from '../safety/useSafety'
import { useGroupMemberships, requestStateForAgent, type AgentRequestState } from './agentContactRequest'
import { ContactRowContextMenu, type ContactRowMenuActions } from './ContactRowActions'
import { useRowContextMenu } from '../../hooks/useRowContextMenu'
import { ShareAgentModal } from './ShareAgentModal'
import { cn } from '@/lib/cn'
import { chatPublicId, displayName, userPublicId } from '../../lib/contactsListSort'
import {
  ct, detailBlockClass, detailBodyClass, detailCaptionClass, detailNoticeClass, detailPlaceholderClass, detailTitleClass, detailTitleTypeClass,
  formatDateTime, getAgentProjectPath, rowKeyActivate
} from './contactsPanelStyles'

/** 移动壳详情页的返回键:列头 leading 槽,44 触控命中框(#4292);安卓返回键走同一个 onBack。 */
export function PaneBackButton({ label, onBack, phonePage = false }: { label: string; onBack: () => void; phonePage?: boolean }) {
  useBackLayer(onBack)
  return <UiIconButton aria-label={label} onClick={onBack} data-phone-page-back={phonePage ? '' : undefined}><ChevronLeft /></UiIconButton>
}


function CommonGroups({
  contactId,
  phoneDirectory,
  onOpenGroupChat
}: {
  contactId: string
  phoneDirectory: boolean
  onOpenGroupChat?: (group: ContactGroupChat) => void
}) {
  // My groups whose roster holds the contact (@@@roster-cell): the same rows the contacts list draws.
  const { groupChats } = useContactsStore()
  const memberships = useGroupMemberships(groupChats)
  const groups = memberships.all(contactId)

  return (
    <div className={detailBlockClass}>
      <div className={cn(detailCaptionClass, 'gg-common-groups-label !mb-2')}>{ct('commonGroups.title')}</div>
      {groups.length === 0 ? (
        <div className={phoneDirectory ? detailCaptionClass : detailNoticeClass}>
          {memberships.state === 'ready' ? ct('commonGroups.empty') : <RosterNotice state={memberships.state} />}
        </div>
      ) : (
        <div className={phoneDirectory ? undefined : 'overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--input-bg)]'}>
          {groups.map((group) => (
            <GroupChatRow
              key={group.id}
              group={group}
              selected={false}
              onSelect={() => onOpenGroupChat?.(group)}
              cardId={group.id}
              directoryMobile={phoneDirectory}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function HumanDetail({
  contact,
  phoneDirectory,
  onSwitchToChat,
  onOpenGroupChat,
}: {
  contact: ContactUser
  phoneDirectory: boolean
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
}) {
  const name = displayName(contact)
  const bio = hasProfile(contact) ? contact.bio : null
  const hasFields = Boolean(contact.email || bio)
  const blocked = useIsBlocked(contact.id)
  const ip = useIpRegionField(contact.id)

  return (
    <>
      {phoneDirectory ? <DetailsHero
        avatar={<Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size="lg" isAgent={false} />}
        name={<h2 className="line-clamp-2 text-center [overflow-wrap:anywhere]">{name}</h2>}
        sub={contact.alias ? <>{ct('profile.originalName')} {contact.display_name}</> : undefined}
      /> : <div className="flex items-start gap-4">
        <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size="lg" isAgent={false} />
        <div className="min-w-0 flex-1">
          <h2 className={detailTitleClass}>{name}</h2>
          {contact.alias ? (
            <div className={cn(detailCaptionClass, '!mt-1')}>
              {ct('profile.originalName')}：{contact.display_name}
            </div>
          ) : null}
          {contact.email ? (
            <div className="!mt-2 flex items-center gap-2 text-sm text-[var(--muted-fg)]">
              <Mail size={14} />
              <span>{contact.email}</span>
            </div>
          ) : null}
          <PersonAliasField contact={contact} />
        </div>
      </div>}

      <div className="!mt-4 flex flex-wrap gap-2 gg-directory-profile-actions">
        {blocked ? null : <ActionButton
          primary
          icon={phoneDirectory ? null : <MessageCircle size={15} />}
          label={ct('common.sendMessage')} testId={AUTOMATION_TEST_IDS.contactsDetailSendMessageButton}
          onClick={() => onSwitchToChat?.(contact)}
        />}
        {CN_BUILD ? <ContactSafetyActions person={{ id: contact.id, name }} isAgent={false} phone={phoneDirectory} /> : null}
      </div>

      <FieldList className={cn(detailBlockClass, 'gg-directory-profile-fields')}>
        <FieldRow
          label={ct('common.guguNumber')}
          value={
            userPublicId(contact) ? (
              <CopyValue value={userPublicId(contact)!} message={ct('common.copiedGuguNumber')} />
            ) : (
              ct('common.unassigned')
            )
          }
        />
        {ip ? <FieldRow label={ip.label} value={ip.value} /> : null}
        {phoneDirectory ? <PersonAliasField contact={contact} /> : null}
        {hasFields && contact.email ? <FieldRow label={ct('profile.email')} value={contact.email} /> : null}
        {hasFields && bio ? <FieldRow label={ct('profile.bio')} value={bio} /> : null}
      </FieldList>

      <CommonGroups
        contactId={contact.id}
        phoneDirectory={phoneDirectory}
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
  phoneDirectory,
  humanContacts,
  onSwitchToChat,
  onOpenGroupChat,
  onSetAgentPublic,
  onSetAgentDesiredStatus,
  requestState,
  onRequest,
  commonGroup,
}: {
  contact: ContactUser
  phoneDirectory: boolean
  humanContacts: ContactUser[]
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
  onSetAgentPublic: (agentId: string, agentPublic: boolean) => Promise<void>
  onSetAgentDesiredStatus: (agentId: string, desiredStatus: 'online' | 'offline') => Promise<void>
  requestState: AgentRequestState | null
  onRequest?: () => void
  commonGroup: ContactGroupChat | null
}) {
  const shownName = useShownAgentName({ name: contact.display_name, createdAt: contact.created_at ?? undefined })

  const { user } = useAuth()
  const { t: tAgents } = useTranslation('agents')
  const [showShareModal, setShowShareModal] = useState(false)
  const [visibilitySaving, setVisibilitySaving] = useState(false)
  const { status, presence, opening, openRuntime: handleOpenRuntime } = useAgentDisplayStatus(contact.id)
  const { tone: statusTone, label: statusLabel } = useShownAgentContactStatus(contact.id, status, presence.presentation) // #7199
  // Not read yet = null: what it would say is left out, and so are the two switches that write its opposite.
  const profile = hasProfile(contact) ? contact : null
  const desiredStatus = profile?.desired_status === 'offline' ? 'offline' : 'online'
  const isOwned = Boolean(user?.id && contact.owner_user_id === user.id)
  const sourceText = isOwned ? ct('profile.ownedSource') : contact.owner_user_id ? ct('profile.otherOwnerSource') : ct('common.unknown')
  const [desiredStatusSaving, setDesiredStatusSaving] = useState(false)
  const [desiredStatusFailed, setDesiredStatusFailed] = useState(false)
  const { allowsLiveActions } = agentContactPresentation(status)
  const requestLabel = requestState === 'requested'
    ? ct('commonGroups.requested')
    : requestState === 'requesting'
      ? ct('commonGroups.requesting')
      : ct('commonGroups.requestJoin')
  const canOpenCommonGroup = Boolean(!isOwned && commonGroup && onOpenGroupChat)
  useEffect(() => {
    if (allowsLiveActions) return
    setShowShareModal(false)
  }, [allowsLiveActions])
  const togglePublic = async () => {
    if (!profile || !isOwned || !allowsLiveActions || visibilitySaving) return
    setVisibilitySaving(true)
    try {
      await onSetAgentPublic(contact.id, !profile.agent_public)
    } finally {
      setVisibilitySaving(false)
    }
  }
  const toggleDesiredStatus = async () => {
    if (!profile || !isOwned || !allowsLiveActions || desiredStatusSaving) return
    setDesiredStatusSaving(true)
    setDesiredStatusFailed(false)
    try {
      const next = desiredStatus === 'offline' ? 'online' : 'offline'
      await commitManualAgentDesiredStatus(profile, next, () => onSetAgentDesiredStatus(contact.id, next))
    } catch (error) {
      rendererLogger('agents/pause').error({ error }, 'pause agent failed')
      setDesiredStatusFailed(true)
    } finally {
      setDesiredStatusSaving(false)
    }
  }

  // On the phone what else the owner can do is one row of tiles under 「发消息」, as on a chat's page (DetailsTile).
  const action = (props: { icon: ReactNode; label: string; disabled?: boolean; onClick: () => void; testId?: string }) =>
    phoneDirectory ? <DetailsTile {...props} /> : <ActionButton {...props} />
  const secondary = isOwned ? <>
    {action({ icon: <UserPlus size={15} />, label: ct('profile.inviteToAgent'), onClick: () => setShowShareModal(true) })}
    {profile ? action({
      icon: profile.agent_public ? <EyeOff size={15} /> : <Eye size={15} />,
      label: visibilitySaving ? ct('profile.saving') : profile.agent_public ? ct('profile.setPrivate') : ct('profile.setPublic'),
      disabled: visibilitySaving, onClick: togglePublic,
    }) : null}
    {profile ? action({
      icon: <Power size={15} />,
      label: desiredStatusSaving ? ct('profile.saving') : desiredStatus === 'offline' ? ct('profile.setOnline') : ct('profile.setOffline'),
      disabled: desiredStatusSaving, onClick: toggleDesiredStatus,
    }) : null}
    {platform.capabilities.agentRuntime ? action({
      icon: <SquareTerminal size={15} />,
      label: opening ? ct('profile.opening') : ct('profile.openRuntime'),
      disabled: opening, onClick: handleOpenRuntime, testId: AUTOMATION_TEST_IDS.contactAgentRuntimeOpenButton,
    }) : null}
  </> : null
  const primaryIcon = (icon: ReactNode) => phoneDirectory ? null : icon

  return (
    <>
      {phoneDirectory ? <>
        <DetailsHero
          avatar={<Avatar name={shownName} avatarUrl={contact.avatar} seed={contact.id} size="lg" isAgent />}
          name={<OwnedAgentNameEditor key={contact.id} agentId={contact.id} name={contact.display_name} ownerUserId={contact.owner_user_id} status={status} className="text-center"><h2>{shownName}</h2></OwnedAgentNameEditor>}
          sub={statusTone && statusLabel ? <span data-agent-status-surface="contact-detail" data-agent-id={contact.id} className="flex items-center gap-[6px]"><AgentContactStatusMark tone={statusTone} />{statusLabel}</span> : undefined}
        />
        {profile?.bio ? <p className="-mt-2 mb-[18px] text-center text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--muted-fg)] [text-wrap:balance]">{profile.bio}</p> : null}
      </> : <div className="flex items-start gap-4">
        <Avatar name={shownName} avatarUrl={contact.avatar} seed={contact.id} size="lg" isAgent />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <OwnedAgentNameEditor key={contact.id} agentId={contact.id} name={contact.display_name} ownerUserId={contact.owner_user_id} status={status} className={detailTitleTypeClass}>
              <h2>{shownName}</h2>
            </OwnedAgentNameEditor>
            <Chip>{ct('common.agent')}</Chip>
            <AgentContactStatusChip agentId={contact.id} tone={statusTone} label={statusLabel} />
          </div>
          {profile?.bio ? (
            <p className="!mt-2 max-w-[620px] text-sm text-[var(--muted-fg)]">
              {profile.bio}
            </p>
          ) : null}
        </div>
      </div>}

      {(allowsLiveActions && isOwned) || canOpenCommonGroup || (!commonGroup && requestState) || (CN_BUILD && !isOwned) ? <div className="!mt-4 flex flex-wrap gap-2 gg-directory-profile-actions">
        {allowsLiveActions && isOwned ? <ActionButton
          primary
          icon={primaryIcon(<MessageCircle size={15} />)}
          label={ct('common.sendMessage')} testId={AUTOMATION_TEST_IDS.contactsDetailSendMessageButton}
          onClick={() => onSwitchToChat?.(contact)}
        /> : null}
        {!isOwned && commonGroup && onOpenGroupChat ? (
          <ActionButton
            primary
            icon={primaryIcon(<MessageCircle size={15} />)}
            label={ct('commonGroups.open')}
            onClick={() => onOpenGroupChat?.(commonGroup)}
          />
        ) : null}
        {!isOwned && !commonGroup && requestState ? (
          <ActionButton
            primary={requestState === 'available'}
            icon={primaryIcon(<UserPlus size={15} />)}
            label={requestLabel}
            disabled={requestState !== 'available'}
            onClick={requestState === 'available' ? onRequest : undefined}
          />
        ) : null}
        {phoneDirectory && secondary ? <div className="grid w-full auto-cols-fr grid-flow-col gap-2">{secondary}</div> : secondary}
        {CN_BUILD && !isOwned ? <ContactSafetyActions person={{ id: contact.id, name: shownName }} isAgent phone={phoneDirectory} /> : null}
      </div> : null}

      {desiredStatusFailed && <div role="alert" className={cn(detailNoticeClass, 'text-[var(--danger-fg)]')}>
        {tAgents('settings.profile.pauseFailed')}
      </div>}

      <FieldList className={cn(detailBlockClass, 'gg-directory-profile-fields')}>
        <FieldRow
          label={ct('common.guguNumber')}
          value={
            userPublicId(contact) ? (
              <CopyValue value={userPublicId(contact)!} message={ct('common.copiedGuguNumber')} />
            ) : (
              ct('common.unassigned')
            )
          }
        />
        {statusLabel && !phoneDirectory ? <FieldRow label={ct('profile.currentStatus')} value={statusLabel} /> : null}
        {allowsLiveActions && profile ? <FieldRow label={ct('profile.desiredStatus')} value={desiredStatus === 'offline' ? ct('profile.manualOffline') : ct('profile.online')} /> : null}
        <FieldRow label={ct('profile.source')} value={sourceText} />
        <FieldRow label={ct('profile.createdAt')} value={formatDateTime(contact.created_at)} />
        {allowsLiveActions && profile ? (
          <FieldRow
            label={ct('profile.publicStatus')}
            value={profile.agent_public ? ct('profile.publicValue') : ct('profile.privateValue')}
          />
        ) : null}
        {profile ? <FieldRow label={ct('profile.projectPath')} value={getAgentProjectPath(profile) ?? ct('profile.unconfigured')} /> : null}
        {contact.email ? <FieldRow label={ct('profile.email')} value={contact.email} /> : null}
        {profile?.bio && !phoneDirectory ? <FieldRow label={ct('profile.bio')} value={profile.bio} /> : null}
      </FieldList>
      <CommonGroups
        contactId={contact.id}
        phoneDirectory={phoneDirectory}
        onOpenGroupChat={onOpenGroupChat}
      />
      {showShareModal ? (
        <ShareAgentModal
          agent={contact}
          contacts={humanContacts}
          onClose={() => setShowShareModal(false)}
          onOpenGroupChat={onOpenGroupChat}
        />
      ) : null}
    </>
  )
}

// The phone's profile page says whose profile it is under the face; its header says what the page is.
function headerTitle(contact: ContactUser | null, phoneDirectory: boolean | undefined, name: string) {
  if (!phoneDirectory || !contact) return name
  return ct(contact.type === 'agent' ? 'profile.agentProfile' : 'profile.personProfile')
}

export function ContactDetail({
  contact,
  humanContacts,
  sentRequestIds,
  requestingAgentId,
  groupChats,
  mobile = false,
  phoneDirectory = false,
  onBack,
  onSwitchToChat,
  onOpenGroupChat,
  onRequestAgent,
  onSetAgentPublic,
  onSetAgentDesiredStatus,
}: {
  contact: ContactUser | null
  humanContacts: ContactUser[]
  sentRequestIds: Set<string>
  requestingAgentId: string | null
  groupChats: ContactGroupChat[]
  mobile?: boolean
  phoneDirectory?: boolean
  onBack?: () => void
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
  onRequestAgent: (agent: ContactUser) => Promise<void>
  onSetAgentPublic: (agentId: string, agentPublic: boolean) => Promise<void>
  onSetAgentDesiredStatus: (agentId: string, desiredStatus: 'online' | 'offline') => Promise<void>
}) {
  const shownName = useShownAgentName({ name: contact ? displayName(contact) : ct('panel.contactDetail'), createdAt: contact?.type === 'agent' ? contact.created_at ?? undefined : undefined })
  const title = headerTitle(contact, phoneDirectory, shownName)

  const { user } = useAuth()
  const memberships = useGroupMemberships(groupChats)
  const commonAgentGroup = contact?.type === 'agent' ? memberships.first(contact.id) : null
  const othersAgent = contact?.type === 'agent' && contact.owner_user_id !== user?.id
  // Somebody else's agent: nothing tells me when its profile changes, so its page reads it as it opens (@@@profile-read-on-show),
  // and the bots of a group we share say whether it is a bot (gugu-dev#2745: a bot draws no presence).
  useReadShownProfiles(othersAgent ? [contact.id] : [])
  useGroupBot(othersAgent ? commonAgentGroup?.id : null, contact?.id)
  const agentRequestState = contact?.type === 'agent'
    ? requestStateForAgent({
        agent: contact,
        currentUserId: user?.id,
        commonGroup: commonAgentGroup,
        sentRequestIds,
        requestingAgentId,
      })
    : null
  return (
    <Pane paneRole="detail" mobile={mobile} data-phone-directory-profile={phoneDirectory ? '' : undefined}>
      {/* @@@1238-top 详情列头与会话头同高同线(--pane-header-h + divider),标题走 PaneHeader 的字阶。 */}
      <PaneHeader
        divider={!phoneDirectory}
        data-phone-header-row={mobile && phoneDirectory ? '' : undefined}
        mobile={mobile}
        title={title}
        leading={mobile && onBack ? <PaneBackButton label={ct('panel.backToContactList')} onBack={onBack} phonePage={phoneDirectory} /> : undefined}
      />

      {contact ? (
        <div className={cn(detailBodyClass(mobile), phoneDirectory && '!px-5 !pt-2')}>
          {contact.type === 'agent' ? (
            <AgentDetail
              contact={contact}
              phoneDirectory={phoneDirectory}
              humanContacts={humanContacts}
              onSwitchToChat={onSwitchToChat}
              onOpenGroupChat={onOpenGroupChat}
              onSetAgentPublic={onSetAgentPublic}
              onSetAgentDesiredStatus={onSetAgentDesiredStatus}
              requestState={agentRequestState}
              onRequest={() => onRequestAgent(contact)}
              commonGroup={commonAgentGroup ?? null}
            />
          ) : (
            <HumanDetail
              contact={contact}
              phoneDirectory={phoneDirectory}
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
  selected,
  pinned = false,
  onSelect,
  cardId,
  directoryMobile = false,
  menu,
}: {
  group: ContactGroupChat
  selected: boolean
  pinned?: boolean
  onSelect: () => void
  cardId?: string
  directoryMobile?: boolean
  menu?: ContactRowMenuActions
}) {
  const { menuPos, onContextMenu, closeMenu } = useRowContextMenu()
  const kindLabel = ct('common.groupChat')
  const publicId = chatPublicId(group)
  const mutedLabel = ct('groupDetail.muted')
  const mutedIndicator = group.is_muted ? (
    <span aria-label={mutedLabel} title={mutedLabel} className="flex text-[var(--muted-fg)]">
      <BellOff size={14} strokeWidth={1.8} aria-hidden="true" />
    </span>
  ) : null
  return (
    <>
      <ListRow
        role="button"
        tabIndex={0}
        data-common-group-card={cardId}
        className={directoryMobile ? 'gg-directory-group-row' : '!rounded-none border-b border-[var(--border)]'}
        selected={selected}
        pinned={pinned}
        emphasis={selected}
        leading={<ContactGroupAvatar group={group} size="sm" />}
        title={groupDisplayName(group)}
        subtitle={
          <>
            {directoryMobile ? null : <>{kindLabel}  </>}{publicId ? `${ct('groupInvite.groupNumber', { number: publicId })} ` : ''}
            <GroupMemberCount id={group.id} />
          </>
        }
        trailing={directoryMobile ? (
          <span className="flex items-center gap-2 text-[var(--muted-fg)]">
            {mutedIndicator}
            <ChevronRight size={16} aria-hidden="true" />
          </span>
        ) : mutedIndicator ?? undefined}
        onClick={onSelect}
        onKeyDown={rowKeyActivate(onSelect)}
        onContextMenu={menu ? onContextMenu : undefined}
      />
      {menu && menuPos ? (
        <ContactRowContextMenu x={menuPos.x} y={menuPos.y} onClose={closeMenu} {...menu} />
      ) : null}
    </>
  )
}
