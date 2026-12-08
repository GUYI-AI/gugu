import type { Hotkey } from '@tanstack/react-hotkeys'
import { observer } from 'mobx-react-lite'
import { useEffect, type ReactNode } from 'react'
import { Avatar, AVATAR_PX } from '@/components/Avatar'
import { Chip } from '@/components/ui/Chip'
import { ListRowContent } from '@/components/ui/ListRow'
import { SessionAvatar } from '@/components/session-watch/StatusGlyph'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import { MessageSquare, Search } from '@/lib/icons'
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList'
import { matchRanges } from '@shared/core/search'
import { sidebarStore } from '@renderer/lib/stores/app-state'
import { Shortcut } from '@renderer/lib/ui/shortcut'
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings'
import { remoteHostsStore } from '../remote-hosts/remote-hosts-store'
import { openConversation, openIdentity, type useNameMatches } from '../command-palette/palette-chats'

/**
 * @@@search-panel — the one panel both finders are: global search (Mod+Shift+F, ⌘F in a chat) and Go to (Mod+K / Mod+O).
 * The same frame, field row, rows and footer; what a row opens is one opener per kind (palette-chats openConversation /
 * openIdentity, a task's session link, a project's page). A row that opens a place (a name, a task, a project) wears the
 * face its sidebar row wears: the same component at the same size (ONE_LIST_AVATAR_PX), ❌ a smaller copy of its own.
 * A `from:` / `in:` candidate only names a filter: it is a member row (CANDIDATE_FACE_PX, the member list's and the member
 * picker's face), so the picker reads as a compact list, not as another page of hits.
 */
export const CANDIDATE_FACE_PX = AVATAR_PX.sm
export const PANEL_CLASS = 'flex max-h-[min(600px,80vh)] flex-col overflow-hidden max-sm:h-full max-sm:max-h-none'
export const FIELD_INPUT_CLASS = 'h-full min-w-24 flex-1 bg-transparent text-[length:var(--font-title)] outline-none placeholder:text-foreground/35'

/** The field row: the search glyph, then what is typed in (chips and the input); the phone page's Cancel at its end. */
export function SearchFieldRow({ children, cancel }: { children: ReactNode; cancel?: ReactNode }) {
  return (
    // The phone page: the field is a filled capsule, roomier than the desktop modal's bare row.
    <div className="flex h-12 shrink-0 items-center gap-2 px-4 max-sm:h-16 max-sm:gap-3">
      <div className="flex h-full min-w-0 flex-1 items-center gap-2 max-sm:h-11 max-sm:rounded-full max-sm:bg-foreground/[0.06] max-sm:px-4">
        <Search className="h-4 w-4 shrink-0 text-foreground/40 max-sm:h-5 max-sm:w-5" />
        {children}
      </div>
      {cancel}
    </div>
  )
}

/** The footer: keys and what they do; `end`, when given, sits at the far end. */
export function PanelHints({ hints, end }: { hints: readonly { keys: readonly Hotkey[]; label: string }[]; end?: { keys: readonly Hotkey[]; label: string } }) {
  const hint = ({ keys, label }: { keys: readonly Hotkey[]; label: string }, className?: string) => (
    <span key={label} className={className ?? 'flex items-center gap-1'}>{keys.map((key) => <Shortcut key={key} hotkey={key} variant="keycaps" />)}{label}</span>
  )
  return (
    <div data-search-keyboard-hints="" className="flex shrink-0 items-center gap-4 border-t border-foreground/[0.08] px-4 py-2 text-xs text-foreground/40 max-sm:hidden">
      {hints.map((item) => hint(item))}
      {end && hint(end, 'ml-auto flex items-center gap-1')}
    </div>
  )
}

/** A row's text with the typed words marked, in both panels' rows (names, tasks, hits). */
export function Highlighted({ text, query }: { text: string; query: string }): ReactNode {
  const parts: ReactNode[] = []
  let at = 0
  for (const { start, end } of matchRanges(text, query)) {
    if (start > at) parts.push(text.slice(at, start))
    parts.push(<mark key={start} className="rounded-[2px] bg-[var(--accent-tint-row)] px-px text-inherit">{text.slice(start, end)}</mark>)
    at = end
  }
  parts.push(text.slice(at))
  return parts
}

/** One result in either finder (Go to's names, search's names and hits): its face, its name or found text, an optional
 *  mark beside the name (a task's other device), time and second line; a Ctrl/Cmd click opens it beside. */
export function ResultRow({ id, testId, face, title, accessory, meta, subtitle, selected, onSelect, onOpen }: {
  id: string; testId: string; face: ReactNode; title: ReactNode; accessory?: ReactNode; meta?: ReactNode; subtitle?: ReactNode
  selected: boolean; onSelect: () => void; onOpen: (beside: boolean) => void
}) {
  return (
    <button type="button" data-testid={testId} data-id={id} role="option" aria-selected={selected} data-selected={selected || undefined}
      onMouseMove={onSelect} onClick={(event) => onOpen(event.metaKey || event.ctrlKey)} className="gg-list-row gg-row max-sm:min-h-11">
      <ListRowContent leading={face} title={title} accessory={accessory} meta={meta} subtitle={subtitle} />
    </button>
  )
}

/** What a name row is in either finder: the props of its ResultRow, its section, and the kind of hit it filters as
 *  (search's tabs filter names and hits by one rule, inFacet: an agent with the agents, the rest with the chats). */
export type NameRow = { id: string; section: 'groups' | 'topics' | 'contacts'; kind: 'message' | 'task'; name: string; face: ReactNode; accessory: ReactNode; open: (beside: boolean) => void }

/** The conversations and people `useNameMatches` found, as rows: one function for both finders, ❌ each its own. */
export function nameRows(named: ReturnType<typeof useNameMatches>): NameRow[] {
  return [
    ...named.chats.map(([id, chat]): NameRow => {
      const name = chat.alias || chat.name || ''
      const topic = chat.kind === 'topic'
      return { id, section: topic ? 'topics' : 'groups', kind: 'message', name, face: <ChatFace chatId={id} name={name} topic={topic} />, accessory: null, open: (beside) => openConversation(id, beside) }
    }),
    ...named.people.map((person): NameRow => ({
      id: person.id, section: 'contacts', kind: person.agent ? 'task' : 'message', name: person.name, face: <PersonFace userId={person.id} name={person.name} />,
      accessory: <OtherDevice agentId={person.id} />, open: (beside) => openIdentity(person.id, beside),
    })),
  ]
}

/**
 * The other device a task (or an agent's task) runs on, beside its name in either finder; nothing for this computer.
 */
export const OtherDevice = observer(function OtherDevice({ sessionId, agentId }: { sessionId?: string; agentId?: string }) {
  const listed = remoteHostsStore.allListedSessions().find(({ summary }) =>
    summary.conversationId === sessionId || (!!agentId && summary.agent?.userId === agentId))
  const label = listed && remoteHostsStore.device(listed.deviceId)?.label
  return label ? <Chip>{label}</Chip> : null
})

/**
 * Keep the selected row in view, in both finders: the browser's nearest scroll on the row as laid out. ❌ The list
 * window's scrollToIndex: it computes from the viewport size and offset its ResizeObserver last reported, and the first
 * results arrive in the commit that grows the list from the landing's height, so it jumped the first row under the tabs.
 */
export function useRevealSelected(list: HTMLElement | null, selected: string | undefined) {
  useEffect(() => { list?.querySelector('[role=option][aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' }) }, [list, selected])
}

/** A conversation's face as its sidebar row draws it: a group's (initials or picture), a topic's mark, a 1:1's peer. */
export const ChatFace = observer(function ChatFace({ chatId, name, topic, peerId, size = ONE_LIST_AVATAR_PX }: { chatId: string; name: string; topic?: boolean; peerId?: string | null; size?: number }) {
  const picture = useChatSummariesSelect((summaries) => summaries.get(chatId)?.avatar ?? null)
  if (topic) return <span className="grid shrink-0 place-items-center" style={{ width: size, height: size }}><MessageSquare size={13} className="text-foreground/45" /></span>
  if (peerId) return <PersonFace userId={peerId} name={name} size={size} />
  return <Avatar variant="group" name={name} seed={chatId} avatarUrl={picture} size={size} />
})

/** A person's or an agent's face, as their row and their messages draw it. */
export const PersonFace = observer(function PersonFace({ userId, name, size = ONE_LIST_AVATAR_PX }: { userId: string; name: string; size?: number }) {
  const identity = useAvatarIdentity(userId)
  return <Avatar name={identity?.display_name ?? name} avatarUrl={identity?.avatar} seed={userId} size={size} isAgent={identity?.type === 'agent'} />
})

/** A task's face, as its row in the one list draws it: its agent's, with its status. */
export const SessionFace = observer(function SessionFace({ sessionId }: { sessionId: string }) {
  const entry = sidebarStore.placement.nodeById.get(sessionId)?.item
  return <SessionAvatar agentId={sessionAgentBindings.bindingFor(sessionId)?.agentUserId} sessionId={sessionId} presentation={entry?.presentation ?? null} size={ONE_LIST_AVATAR_PX} />
})
