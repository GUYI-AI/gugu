import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { resolveListenModeDefault } from '@gugu/core/cloud/listenMode'
import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { ContactGroupChat, ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { agentHomeGroup } from '@renderer/features/sidebar/inner-sidebar-scope'
import { useMobileShell } from '../../hooks/useMobileShell'
import { chatService } from '../../lib/chat'
import { readChatSummaries } from '../../lib/chatSummariesBridge'
import { confirmDanger } from '../../lib/confirmDanger'
import { followLink } from '../../lib/guguLinks'
import { rendererLogger } from '../../lib/log'
import { useRosterCells } from '../../lib/rosterChanges'
import { messageForUser } from '../../lib/userFacingError'
import { useChatStore } from '../../store/chatContext'
import { useContactsStore } from '../../store/contactsContext'
import { SettingsPageFrame, SettingsPageHead } from '../chat/groupSettingsUi'
import { settingsBodyStyle, settingsMobileBodyStyle } from '../chat/groupSettingsStyles'
import { useGroupMemberships } from '../contacts/groupMemberships'
import { GroupChatRow } from '../contacts/ContactDetail'
import { ct } from '../contacts/contactsPanelStyles'
import { useToast } from '../toastContext'
import { Button } from '../ui/Button'
import { ReadFailed } from '../ui/ReadFailed'
import { groupRoster } from '../../hooks/useRoomCollab'
import { Unknown } from '../ui/Unknown'

const log = rendererLogger('agents/groups')

/**
 * The groups my agent is in: press one to go there. 管理 turns the rows into choices; the bar under them changes how
 * it listens in the chosen ones, or takes it out of them. What did not go through stays chosen and is said.
 */
export function AgentGroupsPage({ agent, onBack, onOpened }: {
  agent: ContactWithProfile
  onBack: () => void
  /** A group was opened from here. */
  onOpened?: () => void
}) {
  const { t } = useTranslation('agents')
  const { t: messaging } = useTranslation('messaging')
  const { toast } = useToast()
  const mobile = useMobileShell()
  const { groupChats } = useContactsStore()
  const { refreshChats } = useChatStore('refreshChats')
  const memberships = useGroupMemberships(groupChats)
  const groups = memberships.all(agent.id)
  const rooms = useRosterCells(groups.map((group) => group.id))
  const [managing, setManaging] = useState(false)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const picked = groups.filter((group) => chosen.has(group.id))

  const seatOf = (chatId: string) => {
    const room = rooms[chatId]
    return room && room !== 'error' ? room.seats.find((seat) => seat.user_id === agent.id) : undefined
  }
  const listens = (chatId: string) => {
    const seat = seatOf(chatId)
    return seat ? resolveListenModeDefault(seat.listen_mode) : undefined
  }
  const toActive = !picked.length || picked.some((group) => listens(group.id) !== 'active')
  const nextMode = toActive ? 'active' as const : 'passive' as const

  // The last group left while the list was open: there is no list to be on.
  const emptied = memberships.state === 'ready' && groups.length === 0
  useEffect(() => { if (emptied) onBack() }, [emptied, onBack])

  const run = async (targets: readonly ContactGroupChat[], change: (chatId: string) => Promise<unknown>) => {
    setBusy(true)
    const results = await Promise.allSettled(targets.map((group) => change(group.id)))
    const failed = targets.flatMap((group, i) => {
      const result = results[i]!
      return result.status === 'rejected' ? [{ group, reason: result.reason }] : []
    })
    setChosen(new Set(failed.map(({ group }) => group.id)))
    setBusy(false)
    if (!failed.length) return
    for (const { group, reason } of failed) log.error({ chatId: group.id, error: String(reason) }, 'agent group change failed')
    toast(t('details.groups.failed', { count: failed.length }), 'error',
      failed.map(({ group, reason }) => `${groupDisplayName(group)}: ${messageForUser(reason)}`).join('\n'))
  }

  const turn = () => void run(picked.filter((group) => listens(group.id) !== nextMode),
    (chatId) => chatService.setAgentListenMode(chatId, agent.id, nextMode))

  const remove = async () => {
    const only = picked.length === 1 ? picked[0]! : null
    const home = only ? agentHomeGroup(agent.id, readChatSummaries() ?? new Map()) : null
    const confirmed = await confirmDanger({
      title: only ? t('details.groups.removeOne', { name: agent.display_name, group: groupDisplayName(only) })
        : t('details.groups.removeMany', { name: agent.display_name, count: picked.length }),
      description: only && home && home.chatId !== only.id ? messaging('group.memberList.removeOwnAgentStays', { group: home.name }) : undefined,
      confirmLabel: messaging('group.memberList.removeOwnAgentConfirm'),
    })
    if (confirmed) await run(picked, (chatId) => chatService.removeGroupMember(chatId, agent.id))
  }

  const toggle = (chatId: string) => setChosen((current) => {
    const next = new Set(current)
    if (!next.delete(chatId)) next.add(chatId)
    return next
  })
  const open = (chatId: string) => {
    onOpened?.()
    void followLink({ kind: 'chat', chatId })
  }

  const detail = (chatId: string) => {
    const room = rooms[chatId]
    if (!room || room === 'error') return <Unknown className="w-20" />
    const mode = listens(chatId)
    return t(mode === 'active' ? 'details.groups.memberActive' : mode === 'passive' ? 'details.groups.memberPassive' : 'details.groups.member',
      { count: room.seats.length })
  }

  // What failed is the list of my groups, or the seats of one of them.
  const retry = () => Promise.all([refreshChats(), ...groupChats.map((group) => groupRoster.refresh(group.id))])

  const bar = `shrink-0 border-t border-[var(--border)] ${mobile
    ? 'flex flex-wrap gap-2 px-4 pt-2 pb-[max(24px,env(safe-area-inset-bottom))]'
    : 'flex h-[60px] items-center gap-2 px-[26px]'}`
  const action = mobile ? '!h-11 flex-1 !rounded-full' : ''

  return (
    <SettingsPageFrame page="groups">
      <SettingsPageHead title={t('details.groups.title')} onBack={onBack} mobile={mobile}
        action={groups.length ? <Button variant="ghost" size="sm" className={mobile ? '!h-11' : '-me-[10px]'} data-testid="agent-groups-manage"
          onClick={() => { setChosen(new Set()); setManaging(!managing) }}>{t(managing ? 'details.groups.done' : 'details.groups.manage')}</Button> : undefined} />
      <div data-testid="agent-groups" style={{ ...(mobile ? settingsMobileBodyStyle : settingsBodyStyle), padding: mobile ? '0 4px' : '4px 14px 26px' }}>
        {memberships.state === 'error' ? <ReadFailed kind="block" message={ct('common.loadFailed')} onRetry={retry} /> : null}
        {!groups.length && memberships.state === 'unknown' ? <div className="px-3 py-2"><Unknown className="w-1/2" /></div> : null}
        {groups.map((group) => (
          <GroupChatRow key={group.id} group={group} selected={false} cardId={group.id} avatarSize={mobile ? 44 : 36}
            className={`${mobile ? 'min-h-16' : 'min-h-14'} rounded-[var(--radius-control)]`} detail={detail(group.id)}
            checked={managing ? chosen.has(group.id) : undefined}
            onSelect={() => (managing ? toggle(group.id) : open(group.id))} />
        ))}
      </div>
      {managing ? (
        <div className={bar} data-testid="agent-groups-bar">
          <span className={`text-[length:var(--font-body)] text-[var(--muted-fg)] tabular-nums ${mobile ? 'w-full text-center' : 'flex-1'}`}>
            {t('details.groups.selected', { count: picked.length })}
          </span>
          <Button variant="secondary" size="sm" className={action} disabled={busy || !picked.length} data-testid="agent-groups-listen" onClick={turn}>
            {messaging(toActive ? 'group.memberList.setActive' : 'group.memberList.setPassive')}
          </Button>
          <Button variant="secondary" size="sm" className={`${action} !text-[var(--danger-fg)]`} disabled={busy || !picked.length} data-testid="agent-groups-remove" onClick={() => void remove()}>
            {t('details.groups.remove')}
          </Button>
        </div>
      ) : null}
    </SettingsPageFrame>
  )
}
