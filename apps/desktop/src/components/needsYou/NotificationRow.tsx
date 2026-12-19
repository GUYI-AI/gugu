import { observer } from 'mobx-react-lite'
import { formatCalendarDay } from '@/i18n/format'
import { useChatStore } from '@/store/chatContext'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Info, KeyRound } from '@/lib/icons'
import type { NotificationEntry } from '@/lib/notification-center'
import type { AgentLine } from './bellGroups'
import { displayStatusOf } from '@gugu/core/shared/ui/agentConversationStatusModels'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { Avatar } from '../Avatar'
import { ListRow } from '../ui/ListRow'
import { useTranslation } from 'react-i18next'

const TIER_ICON = { error: AlertTriangle, warning: AlertTriangle, success: CheckCircle2, info: Info } as const

type Identity = { display_name?: string | null; avatar?: string | null; created_at?: string | null }

/** An agent's line leads with its avatar (with its status mark while unread); every other kind with its icon. */
function Leading({ entry, name, agent, mobile }: { entry: NotificationEntry; name: string; agent?: Identity; mobile: boolean }) {
  if (entry.kind !== 'agent') {
    const Icon = entry.kind === 'password' ? KeyRound : TIER_ICON[entry.tier ?? 'info']
    return <span className={`gg-notification-icon ${mobile ? 'size-12' : 'size-7'}`} data-tier={entry.tier} aria-hidden><Icon size={mobile ? 20 : 14} /></span>
  }
  const { tone } = entry
  const marked = !entry.read && (tone === 'error' || tone === 'needs_user')
  return <Avatar name={name} avatarUrl={agent?.avatar ?? null} seed={entry.agent?.userId} size={mobile ? 48 : 28} isAgent
    agentStatus={marked ? displayStatusOf(tone) : undefined} />
}

/** The second line: what happened, how many times when it happened again; an agent's line adds the task's title. */
function subtitleOf(entry: NotificationEntry, name: string, task: string, times?: string) {
  const shownTask = entry.kind === 'agent' && task !== name ? task : undefined
  return [entry.detail, times, shownTask].filter(Boolean).join(' · ') || undefined
}

const timeOf = ({ at }: NotificationEntry) => at > 0 ? formatCalendarDay(new Date(at).toISOString()) : undefined

/**
 * One line of the bell, the same for every kind (方案 A): who or what it is, when, and in the second line what happened.
 * Unread: bold, with the agent's status mark. Read: muted, regular weight, no mark.
 * The whole line opens it; there is no button and no ✕ on a line.
 */
export const NotificationRow = observer(function NotificationRow({ entry, mobile, onOpen, member, repeats = 1 }: {
  entry: NotificationEntry
  mobile: boolean
  onOpen: () => void
  /** Drawn inside an open group (@@@bell-error-groups): set in under the group's line. */
  member?: boolean
  /** How many times this agent failed in its run (@@@bell-error-groups); this line is the newest. */
  repeats?: number
}) {
  const { t } = useTranslation('main')
  const { identitiesById } = useChatStore('identitiesById')
  const agent: Identity | undefined = entry.agent?.userId ? identitiesById[entry.agent.userId] : undefined
  // An agent still being named shows that it is being named, as everywhere else its name is drawn.
  const createdAt = entry.kind === 'agent' ? agent?.created_at ?? undefined : undefined
  const [name, task] = useShownAgentName([
    { name: (entry.kind === 'agent' && agent?.display_name) || entry.title, createdAt },
    { name: entry.title, createdAt },
  ])
  const unread = !entry.read
  return <ListRow
    data-notification={entry.key}
    data-session-line={entry.agent?.sessionId}
    data-read={entry.read || undefined}
    data-group-member={member || undefined}
    mobile={mobile}
    tabIndex={0}
    role="option"
    aria-selected={false}
    emphasis={unread}
    onClick={onOpen}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen() } }}
    leading={<Leading entry={entry} name={name} agent={agent} mobile={mobile} />}
    title={unread ? name : <span className="font-normal text-[var(--muted-fg)]">{name}</span>}
    meta={timeOf(entry)}
    subtitle={subtitleOf(entry, name, task, repeats > 1 ? t('settings.general.notificationsRepeated', { count: repeats }) : undefined)}
  />
})

/**
 * Agents that failed at about the same time, as one line (@@@bell-error-groups): three of their avatars stacked, how many,
 * the first two tasks and how many more. The line opens and closes the group in place; each member then opens its session.
 */
export const NotificationGroupRow = observer(function NotificationGroupRow({ groupKey, entries: all, agents, open, mobile, onToggle }: {
  groupKey: string
  /** Every error the group holds. */
  entries: readonly NotificationEntry[]
  /** One line per agent, newest first: the group counts and names agents, not errors. */
  agents: readonly AgentLine[]
  open: boolean
  mobile: boolean
  onToggle: () => void
}) {
  const { t } = useTranslation('main')
  const { t: tm } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const unread = all.some(entry => !entry.read)
  const entries = agents.map(line => line.entry)
  const shownTasks = entries.slice(0, 2).map(entry => entry.title).join(tm('shareIntake.listSeparator'))
  const more = entries.length - 2
  const size = mobile ? 48 : 28
  const Chevron = open ? ChevronDown : ChevronRight
  return <ListRow
    data-notification-group={groupKey}
    data-read={!unread || undefined}
    mobile={mobile}
    tabIndex={0}
    role="option"
    aria-selected={false}
    aria-expanded={open}
    emphasis={unread}
    onClick={onToggle}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onToggle() } }}
    leading={<span className="flex" aria-hidden>
      {entries.slice(0, 3).map((entry, index) => {
        const agent: Identity | undefined = entry.agent?.userId ? identitiesById[entry.agent.userId] : undefined
        return <span key={entry.key} className={index > 0 ? (mobile ? '-ms-5' : '-ms-3') : undefined}>
          <Avatar name={agent?.display_name || entry.title} avatarUrl={agent?.avatar ?? null} seed={entry.agent?.userId} size={size} isAgent
            agentStatus={unread && index === Math.min(entries.length, 3) - 1 ? displayStatusOf('error') : undefined} />
        </span>
      })}
    </span>}
    title={unread ? t('settings.general.notificationsErrorGroup', { count: entries.length })
      : <span className="font-normal text-[var(--muted-fg)]">{t('settings.general.notificationsErrorGroup', { count: entries.length })}</span>}
    meta={timeOf(entries[0]!)}
    subtitle={more > 0 ? t('settings.general.notificationsErrorGroupMore', { names: shownTasks, count: more }) : shownTasks}
    trailing={<Chevron size={14} className="text-[var(--muted-fg)]" />}
  />
})
