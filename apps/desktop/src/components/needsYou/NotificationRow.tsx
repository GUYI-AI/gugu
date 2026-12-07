import { observer } from 'mobx-react-lite'
import { formatCalendarDay } from '@/i18n/format'
import { useChatStore } from '@/store/chatContext'
import { AlertTriangle, CheckCircle2, Info, KeyRound } from '@/lib/icons'
import type { NotificationEntry } from '@/lib/notification-center'
import { displayStatusOf } from '@gugu/core/shared/ui/agentConversationStatusModels'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { Avatar } from '../Avatar'
import { ListRow } from '../ui/ListRow'

const TIER_ICON = { error: AlertTriangle, warning: AlertTriangle, success: CheckCircle2, info: Info } as const

type Identity = { display_name?: string | null; avatar?: string | null; created_at?: string | null }

/** An agent's line leads with its avatar (with its status mark while unread); every other kind with its icon. */
function Leading({ entry, name, agent, mobile }: { entry: NotificationEntry; name: string; agent?: Identity; mobile: boolean }) {
  if (entry.kind !== 'agent') {
    const Icon = entry.kind === 'password' ? KeyRound : TIER_ICON[entry.tier ?? 'info']
    return <span className={`gg-notification-icon ${mobile ? 'size-12' : 'size-8'}`} data-tier={entry.tier} aria-hidden><Icon size={mobile ? 20 : 16} /></span>
  }
  const { tone } = entry
  const marked = !entry.read && (tone === 'error' || tone === 'needs_user')
  return <Avatar name={name} avatarUrl={agent?.avatar ?? null} seed={entry.agent?.userId} size={mobile ? 48 : 'sm'} isAgent
    agentStatus={marked ? displayStatusOf(tone) : undefined} />
}

/** The second line: what happened, or once it is over its outcome; an agent's line adds the task's title. */
function subtitleOf(entry: NotificationEntry, name: string, task: string) {
  const second = entry.handled ? entry.handled.outcome || entry.detail : entry.detail
  const shownTask = entry.kind === 'agent' && task !== name ? task : undefined
  return [second, shownTask].filter(Boolean).join(' · ') || undefined
}

function timeOf(entry: NotificationEntry) {
  const at = entry.handled?.at ?? entry.at
  return at > 0 ? formatCalendarDay(new Date(at).toISOString()) : undefined
}

/**
 * One line of the bell, the same for every kind (方案 A): who or what it is, when, and in the second line what happened —
 * or, once it is over, its outcome. Unread: bold, with the agent's status mark. Read: muted, regular weight, no mark.
 * The whole line opens it; there is no button and no ✕ on a line.
 */
export const NotificationRow = observer(function NotificationRow({ entry, mobile, onOpen }: {
  entry: NotificationEntry
  mobile: boolean
  onOpen: () => void
}) {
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
    subtitle={subtitleOf(entry, name, task)}
  />
})
