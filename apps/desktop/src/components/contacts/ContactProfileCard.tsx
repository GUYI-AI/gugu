import { edition } from '@gugu/edition/renderer'
import { displayName } from '@/lib/contactDisplayName'
import { useMyBot } from '../chat/useGroupBots'
import { BotContactCard } from './BotContactCard'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { OwnedAgentNameEditor } from './OwnedAgentNameEditor'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { ReactNode } from 'react'
import { useAgentDisplayStatus } from '../../hooks/useAgentDisplayStatus'
import {
  agentContactPresentation,
  useShownAgentContactStatus,
  type AgentContactTone,
} from '../contactAgentTone'
import { Avatar } from '../Avatar'
import { AgentContactStatusMark } from '../AgentContactStatusMark'
import { AgentHarnessModelChips } from '../AgentHarnessModelChips'
import { CopyValue } from '../CopyValue'
import { Button } from '../ui/Button'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { Info, MessageCircle, Pencil, Trash } from '@/lib/icons'
import { useContactsStore } from '../../store/contactsContext'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { nameClampClass, profileCardStyles as styles } from './contactsPanelStyles'
import { ProfileCardAction } from './ProfileCardAction'
import { AliasInput } from './AliasInput'
import { PersonSafetyMenu } from '../safety/PersonSafetyMenu'
import { useIpRegion } from '../safety/useIpRegion'



const avatarClass = () => cn(styles.avatarBase, styles.avatarShape)

const OrganizationLine = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className={cn(styles.guguNumber, 'max-w-full items-baseline')}>
    <span className={cn(styles.guguNumberLabel, 'shrink-0')}>{label}</span>
    <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
  </div>
)

// @@@2175 与 ContactsPanel 行同款。降暗(.standby)= 静默态(pending/offline);其余不降暗(要显眼)。
const statusClass = (tone: AgentContactTone) =>
  cn(styles.statusBase, (tone === 'pending' || tone === 'offline') && styles.statusStandby)

/** gugu-dev#2745 The viewer's own group bot opens as a bot (BotContactCard); every other agent as below. */
export function AgentContactProfileCard(props: Parameters<typeof AgentProfileCard>[0]) {
  const bot = useMyBot(props.contact.id)
  return bot ? <BotContactCard contact={props.contact} bot={bot} /> : <AgentProfileCard {...props} />
}

function AgentProfileCard({
  contact,
  onSwitchToChat,
  onDetails,
  onDelete,
  onOpenGroup,
}: {
  contact: ContactUser
  onSwitchToChat?: () => void
  onDetails?: () => void
  onDelete?: () => void
  onOpenGroup?: () => void
}) {
  const shownName = useShownAgentName({ name: contact.display_name, createdAt: contact.created_at ?? undefined })
  const { t } = useTranslation('contacts')
  const { status, presence } = useAgentDisplayStatus(contact.id)
  const { allowsLiveActions } = agentContactPresentation(status)
  const { tone, label: statusLabel } = useShownAgentContactStatus(contact.id, status, presence.presentation) // #7199 收回着 ≠ 不在线
  const hasOwnedActions = Boolean(onSwitchToChat || onDetails)
  const { ProfileLines } = edition.directory
  return (
    <div className={cn(styles.card, 'relative')}>
      <PersonSafetyMenu className="absolute right-2 top-2" person={{ id: contact.id, name: shownName, ownerUserId: contact.owner_user_id }} />
      <div className={avatarClass()}>
        <Avatar name={shownName} avatarUrl={contact.avatar} seed={contact.id} size={96} isAgent />
      </div>
      <OwnedAgentNameEditor key={contact.id} agentId={contact.id} name={contact.display_name} ownerUserId={contact.owner_user_id} status={status} className={styles.name}>
        {shownName}
      </OwnedAgentNameEditor>
      {tone ? (
        <div className={statusClass(tone)}>
          <AgentContactStatusMark tone={tone} />
          {statusLabel}
        </div>
      ) : null}
      {/* 与群里的资料卡同一组:harness 与模型两枚胶囊(owner 11-26,兄弟界面一起改)。 */}
      <AgentHarnessModelChips agentId={contact.id} className="mt-2 justify-center" />
      {ProfileLines ? <ProfileLines key={contact.id} id={contact.id} Line={OrganizationLine} /> : null}
      {allowsLiveActions ? (
        hasOwnedActions ? <div className={styles.actions}>
          {allowsLiveActions && onSwitchToChat ? (
            <ProfileCardAction icon={MessageCircle} label={t('common.sendMessage')} testId={AUTOMATION_TEST_IDS.contactsDetailSendMessageButton} onClick={onSwitchToChat} />
          ) : null}
          {/* @@@1990 handler 缺席即不渲染——详情是 owner-only,无权就不给入口。 */}
          {onDetails ? (
            <ProfileCardAction icon={Info} label={t('common.details')} onClick={onDetails} />
          ) : null}
        </div> : null
      ) : null}
      {onOpenGroup ? (
        <div className={styles.actions}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-[130px]"
            data-testid="contact-shared-agent-primary-action"
            onClick={onOpenGroup}
          >
            <MessageCircle size={19} />
            {t('commonGroups.open')}
          </Button>
        </div>
      ) : null}
      {allowsLiveActions && onDelete ? (
        <button type="button" className={styles.delete} onClick={onDelete}>
          <Trash size={14} />
          {t('contextMenu.deleteAgent')}
        </button>
      ) : null}
    </div>
  )
}

// #5645 备注编辑:行为在 AliasInput。
// 直接读 contacts store 而不走 props:宿主 ContactsPanel 行数被 CI 冻结,MemberProfilePopover 同款。
export function PersonAliasField({ contact }: { contact: ContactUser }) {
  const { t } = useTranslation('contacts')
  const { updateContactAlias } = useContactsStore()
  if (contact.alias === undefined) return null
  return (
    <label className={styles.aliasRow}>
      <span className={styles.aliasLabel}>{t('profile.alias')}</span>
      <span className={styles.aliasBox}>
        <AliasInput key={contact.id} data-testid={AUTOMATION_TEST_IDS.contactsDetailAliasInput}
          className={styles.aliasInput} alias={contact.alias} onSave={(alias) => updateContactAlias(contact.id, alias)} />
        <Pencil aria-hidden size={14} className={styles.aliasPen} />
      </span>
    </label>
  )
}

export function PersonContactProfileCard({
  contact,
  onSwitchToChat
}: {
  contact: ContactUser
  onSwitchToChat?: () => void
}) {
  const { t } = useTranslation('contacts')
  const hasAlias = Boolean(contact.alias?.trim())
  const region = useIpRegion(contact.id)
  const { ProfileLines } = edition.directory
  return (
    <div className={cn(styles.card, 'relative')}>
      <PersonSafetyMenu className="absolute right-2 top-2" person={{ id: contact.id, name: displayName(contact) }} />
      <div className={avatarClass()}>
        <Avatar name={contact.display_name} avatarUrl={contact.avatar} seed={contact.id} size={96} isAgent={false} />
      </div>
      <div className={styles.name}><span className={nameClampClass} title={displayName(contact)}>{displayName(contact)}</span></div>
      {hasAlias ? (
        <div className={styles.guguNumber} data-testid={AUTOMATION_TEST_IDS.contactsDetailOriginalName}>
          <span className={styles.guguNumberLabel}>{t('profile.originalName')}</span>
          <span className={styles.originalName}>{contact.display_name}</span>
        </div>
      ) : null}
      <div className={styles.guguNumber}>
        <span className={styles.guguNumberLabel}>{t('common.guguNumber')}</span>
        {contact.gugu_number == null ? (
          <span>{t('common.unassigned')}</span>
        ) : (
          <CopyValue value={String(contact.gugu_number)} message={t('common.copiedGuguNumber')} />
        )}
      </div>
      {region ? (
        <div className={styles.guguNumber}>
          <span className={styles.guguNumberLabel}>{region.label}</span>
          <span>{region.value}</span>
        </div>
      ) : null}
      {ProfileLines ? <ProfileLines key={contact.id} id={contact.id} Line={OrganizationLine} /> : null}
      <PersonAliasField contact={contact} />
      <div className={styles.actions}>
        <ProfileCardAction icon={MessageCircle} label={t('common.sendMessage')} testId={AUTOMATION_TEST_IDS.contactsDetailSendMessageButton} onClick={onSwitchToChat} />
      </div>
    </div>
  )
}
