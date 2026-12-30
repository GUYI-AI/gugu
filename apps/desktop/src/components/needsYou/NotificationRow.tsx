import { inTheme, type Themed } from '@/lib/brand'
import { useBrand } from '@/lib/brand-react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import { displayStatusOf } from '@gugu/core/shared/ui/agentConversationStatusModels'
import { formatCalendarDay } from '@/i18n/format'
import { useChatStore } from '@/store/chatContext'
import { ChevronDown, ChevronRight, KeyRound, Server } from '@/lib/icons'
import type { NotificationEntry } from '@/lib/notification-center'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useContactAliases } from '@/hooks/useContactAliases'
import { shownAs } from '@/lib/contactDisplayName'
import { AgentIcon } from '@renderer/lib/components/agent-icon'
import { statusWords } from './agentEventFeed'
import { programOf } from './bellAnswers'
import { agentOf, type BellLine } from './bellGroups'
import { Avatar } from '../Avatar'
import { ListRow } from '../ui/ListRow'

/** A line's face is the avatar's size: 28 on the desktop, 40 on the phone (the chat list it takes the place of). */
const faceSize = (mobile: boolean) => mobile ? 40 : 28
const faceClass = (mobile: boolean) => mobile ? 'size-10' : 'size-7'
const timeOf = ({ at }: NotificationEntry) => at > 0 ? formatCalendarDay(new Date(at).toISOString()) : undefined

/** The messages a line of undelivered ones speaks of: a message sent again and failing again is still one. */
const messagesOf = (entries: readonly NotificationEntry[]) =>
  new Set(entries.map(entry => entry.key.slice(0, entry.key.lastIndexOf('#')))).size

/** The new device a password entry is about, or the remote machine a card of its own is about. */
const isDevice = ({ kind, key, detail }: NotificationEntry) => !!detail && (kind === 'password' ? key.startsWith('password-device:') : key.startsWith('card:ssh-link:'))

/** Whose line an entry is, told from what the entry already holds. */
function useSender(entry: NotificationEntry) {
  const { identitiesById, chats } = useChatStore('identitiesById', 'chats')
  const { kind, agent, from, chatId } = entry
  const chat = chatId ? chats.find(item => item.id === chatId) : undefined
  // The agent of a session (what failed or waits), who a request is from, or the other of the
  // chat a message was not delivered to. A chat without one other is a group.
  const userId = agent ? agent.userId : from?.id ?? chat?.peer_user_id ?? undefined
  const identity = userId ? identitiesById[userId] : undefined
  const group = chat && !chat.peer_user_id ? chat : undefined
  const program = programOf(entry)
  const device = isDevice(entry)
  // None of these: Gugu's own (a card, or an entry from before lines said whose they are).
  const own = kind !== 'agent' && !(agent || from || chatId || program || device)
  const isAgent = kind === 'agent' || !!from?.isAgent || identity?.type === 'agent'
  return { userId, identity, group, chatId, program, device, own, isAgent }
}

type Sender = ReturnType<typeof useSender>

function lineFace(entry: NotificationEntry, sender: Sender, name: string, marked: boolean, mobile: boolean, icon: Themed) {
  const { userId, identity, group, chatId, program, device, own, isAgent } = sender
  const size = faceSize(mobile)
  const mark = (child: React.ReactNode, gugu?: boolean) =>
    <span className={`gg-notification-mark ${faceClass(mobile)}`} data-gugu={gugu || undefined} aria-hidden>{child}</span>
  if (own) return mark(<img src={inTheme(icon)} alt="" />, true)
  if (program) return mark(<AgentIcon id={program} size={Math.round(size * 0.58)} />)
  const DeviceIcon = entry.kind === 'card' ? Server : KeyRound
  if (device) return mark(<DeviceIcon size={mobile ? 20 : 14} />)
  if (group) return <Avatar variant="group" name={name} avatarUrl={group.avatar ?? null} seed={group.id} size={size} />
  const tone = entry.kind === 'agent' && marked && (entry.tone === 'error' || entry.tone === 'needs_user') ? entry.tone : undefined
  return <Avatar name={name} avatarUrl={identity?.avatar ?? null} seed={userId ?? chatId}
    size={size} isAgent={isAgent} agentStatus={tone ? displayStatusOf(tone) : undefined} />
}

/** A permission answered from this line: its word, and whether the line is still open over it. */
type Answered = { word: string; open: boolean }

/** What a line says: who it is, its face, and what happened. */
function useLine({ entry, folded }: BellLine, mobile: boolean, waiting?: boolean, answered?: Answered) {
  const { t } = useTranslation('main')
  const sender = useSender(entry)
  const { icon } = useBrand()
  const { userId, identity, group, own, isAgent } = sender
  const aliases = useContactAliases()
  // A line is unread while anything it holds is.
  const unread = [entry, ...folded].some(item => !item.read)
  const known = own ? t('settings.general.notificationsGugu')
    : group ? chatDisplayName(group, undefined) : shownAs(identity?.display_name || entry.title, aliases[userId ?? ''])
  // An agent still being named shows that it is being named, as everywhere else its name is drawn.
  const createdAt = isAgent ? identity?.created_at ?? undefined : undefined
  const [name, task] = useShownAgentName([{ name: known, createdAt }, { name: entry.title, createdAt }])
  const what = own ? entry.title : answered ? answeredWords(answered, name, task, t) : whatHappened({ entry, folded }, { name, task }, t)
  // A failure's mark goes once seen; a wait's stays until the wait is over, when that is known.
  // An answered line can have nothing left to say while open; it keeps its second line, so it does not change shape.
  return { name, what: what || (answered ? '\u00a0' : undefined), face: () => lineFace(entry, sender, name, waiting ?? unread, mobile, icon), unread }
}

/** Once answered the line no longer says it waits: the task, after the answer's word when the line is closed over it. */
const answeredWords = ({ word, open }: Answered, name: string, task: string | undefined, t: TFunction<'main'>) =>
  [open ? undefined : word, task && !name.includes(task) ? task : undefined]
    .filter(Boolean).join(t('settings.general.notificationsClauseSeparator'))

/** The second line of a line that is not Gugu's own (a card of its own says its title there). */
function whatHappened({ entry, folded }: BellLine, { name, task }: { name: string; task?: string }, t: TFunction<'main'>) {
  if (entry.chatId) {
    const count = messagesOf([entry, ...folded])
    return t(count > 1 ? 'settings.general.notificationsUndeliveredMany' : 'settings.general.notificationsUndeliveredOne', { count })
  }
  if (entry.kind !== 'agent') return entry.detail
  const times = folded.length && entry.tone === 'error' ? t('settings.general.notificationsRepeated', { count: folded.length + 1 }) : undefined
  // The task, unless the name already says it.
  return [entry.detail, times, task && !name.includes(task) ? task : undefined]
    .filter(Boolean).join(t('settings.general.notificationsClauseSeparator'))
}

/**
 * One line of the bell, the same for every kind: whose it is (face and name), when, and in the second line what happened.
 * Unread: the name in bold, with an agent's status mark. The whole line opens it.
 */
export const NotificationRow = observer(function NotificationRow({ entry, folded = [], mobile, onOpen, member, waiting, answered, expanded, trailing }: Omit<BellLine, 'folded'> & {
  /** The older entries this line also says (@@@bell-lines). */
  folded?: NotificationEntry[]
  mobile: boolean
  onOpen: () => void
  /** Drawn inside an open group (@@@bell-error-groups): set in under the group's line. */
  member?: boolean
  /** A wait its host still holds (false: over); undefined: not known. */
  waiting?: boolean
  answered?: Answered
  /** A line that opens in place: whether it is open. */
  expanded?: boolean
  /** What the line can be answered with, at the end of its second line (@@@bell-actions). */
  trailing?: React.ReactNode
}) {
  const { name, what, face, unread } = useLine({ entry, folded }, mobile, waiting, answered)
  return <ListRow
    data-notification={entry.key}
    data-session-line={entry.kind === 'agent' ? entry.agent?.sessionId : undefined}
    data-read={!unread || undefined}
    data-group-member={member || undefined}
    mobile={mobile}
    tabIndex={0}
    role="option"
    aria-selected={false}
    aria-expanded={expanded}
    emphasis={unread}
    onClick={onOpen}
    // A key pressed on a button of the line is the button's.
    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen() } }}
    leading={face()}
    title={name}
    meta={timeOf(entry)}
    subtitle={what}
    trailing={trailing}
  />
})

/**
 * Agents that failed at about the same time, as one line (@@@bell-error-groups): two of their faces in the place of one,
 * how many, what happened and their names. The line opens and closes the group in place; each member then opens its session.
 */
export const NotificationGroupRow = observer(function NotificationGroupRow({ groupKey, entries, agents: lines, open, mobile, onToggle }: {
  groupKey: string
  /** Every error the group holds. */
  entries: readonly NotificationEntry[]
  /** Its lines, newest first. */
  agents: readonly BellLine[]
  open: boolean
  mobile: boolean
  onToggle: () => void
}) {
  const { t } = useTranslation('main')
  const { t: tm } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const aliases = useContactAliases()
  // The group counts and names agents, not lines.
  const agents = [...new Map(lines.map(line => [agentOf(line.entry), line.entry])).values()].map(entry => {
    const identity = entry.agent?.userId ? identitiesById[entry.agent.userId] : undefined
    return { entry, name: shownAs(identity?.display_name || entry.title, aliases[entry.agent?.userId ?? '']), avatar: identity?.avatar ?? null }
  })
  const unread = entries.some(entry => !entry.read)
  const size = faceSize(mobile)
  const newest = agents[0]!.entry
  // What happened to all of them, when it is one thing; a plain failure otherwise.
  const what = new Set(entries.map(entry => entry.detail)).size > 1 ? statusWords('error', null) : newest.detail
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
    leading={<span className={`gg-notification-pair ${faceClass(mobile)}`} aria-hidden>
      {agents.slice(0, 2).map(agent => <span key={agent.entry.key}>
        <Avatar name={agent.name} avatarUrl={agent.avatar} seed={agent.entry.agent?.userId} size={Math.round(size * 0.64)} isAgent />
      </span>)}
    </span>}
    title={t('settings.general.notificationsAgentGroup', { count: agents.length })}
    meta={timeOf(newest)}
    subtitle={[what, agents.map(agent => agent.name).join(tm('shareIntake.listSeparator'))].filter(Boolean).join(t('settings.general.notificationsColon'))}
    // The arrow lines up with the time; the downward one is drawn wider.
    trailing={<Chevron size={14} className={`text-[var(--muted-fg)] ${open ? '-me-[3px]' : '-me-1'}`} />}
  />
})
