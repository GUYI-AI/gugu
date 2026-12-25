import type { Hotkey } from '@tanstack/react-hotkeys'
import { observer } from 'mobx-react-lite'
import { useEffect, type ReactNode } from 'react'
import { Avatar, AVATAR_PX, type AvatarProps } from '@/components/Avatar'
import { Chip } from '@/components/ui/Chip'
import { ListRowContent } from '@/components/ui/ListRow'
import { SessionAvatar } from '@/components/session-watch/StatusGlyph'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import { MessageSquare, Search } from '@/lib/icons'
import { matchRanges } from '@shared/core/search'
import { sidebarStore } from '@renderer/lib/stores/app-state'
import { Shortcut } from '@renderer/lib/ui/shortcut'
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings'
import { remoteHostsStore } from '../remote-hosts/remote-hosts-store'

/**
 * @@@search-panel — the one panel both finders are: global search (Mod+Shift+F, ⌘F in a chat) and Go to (Mod+K / Mod+O).
 * The same frame, field row, rows and footer. Results and filter candidates use the member-list avatar size.
 * Two lines down both: the faces 16 in, the words after one face column and its gap (FINDER_COLUMNS; the phone page has
 * its own, phone-message-search.css); the field's glyph sits in that column. ❌ Set on PANEL_CLASS: the command palette
 * has no faces and keeps its own field.
 */
export const FINDER_COLUMNS = '[--search-col:32px] [--search-gap:10px]'
export const PANEL_CLASS = 'flex max-h-[min(600px,80vh)] flex-col overflow-hidden max-sm:h-full max-sm:max-h-none'
export const FIELD_INPUT_CLASS = 'h-full min-w-24 flex-1 bg-transparent text-[length:var(--font-title)] outline-none placeholder:text-foreground/35'

/** The field row: the search glyph, then what is typed in (chips and the input); the phone page's Cancel at its end. */
export function SearchFieldRow({ children, cancel }: { children: ReactNode; cancel?: ReactNode }) {
  return (
    // The phone page: the field is a filled capsule, roomier than the desktop modal's bare row.
    <div className="flex h-12 shrink-0 items-center gap-2 px-4 max-sm:h-16 max-sm:gap-3">
      <div className="flex h-full min-w-0 flex-1 items-center gap-[var(--search-gap,8px)] max-sm:h-11 max-sm:rounded-full max-sm:bg-foreground/[0.06] max-sm:px-4">
        <span data-search-glyph="" className="grid w-[var(--search-col,auto)] shrink-0 place-items-center">
          <Search className="h-4 w-4 text-foreground/40 max-sm:h-5 max-sm:w-5" />
        </span>
        {children}
      </div>
      {cancel}
    </div>
  )
}

/** The footer: keys and what they do. */
export function PanelHints({ hints }: { hints: readonly { keys: readonly Hotkey[]; label: string }[] }) {
  return (
    <div data-search-keyboard-hints="" className="flex shrink-0 items-center gap-4 border-t border-foreground/[0.08] px-4 py-2 text-xs text-foreground/40 max-sm:hidden">
      {hints.map(({ keys, label }) => <span key={label} className="flex items-center gap-1">{keys.map((key) => <Shortcut key={key} hotkey={key} variant="keycaps" />)}{label}</span>)}
    </div>
  )
}

/** A row's text with the typed words marked, in both panels' rows (names, tasks, hits). */
export function Highlighted({ text, query }: { text: string; query: string }): ReactNode {
  const parts: ReactNode[] = []
  let at = 0
  for (const { start, end } of matchRanges(text, query)) {
    if (start > at) parts.push(text.slice(at, start))
    parts.push(<mark key={start} className="rounded-[2px] bg-[var(--accent-tint-row)] px-px text-[var(--fg)]">{text.slice(start, end)}</mark>)
    at = end
  }
  parts.push(text.slice(at))
  return parts
}

/** One result in either finder (Go to's names, search's names and hits): its face, its name or found text, an optional
 *  mark beside the name (a task's other device), time and second line; a Ctrl/Cmd click opens it beside. */
export function ResultRow({ id, testId, face, title, accessory, meta, subtitle, trailing, selected, onSelect, onOpen }: {
  id: string; testId: string; face: ReactNode; title: ReactNode; accessory?: ReactNode; meta?: ReactNode; subtitle?: ReactNode; trailing?: ReactNode
  selected: boolean; onSelect: () => void; onOpen: (beside: boolean) => void
}) {
  return (
    <button type="button" data-testid={testId} data-id={id} data-pick-row={id} role="option" aria-selected={selected} data-selected={selected || undefined}
      onMouseMove={onSelect} onClick={(event) => onOpen(event.metaKey || event.ctrlKey)} className="gg-list-row gg-row !gap-[var(--search-gap,8px)] max-sm:min-h-11 [&_.gg-list-row-title]:!font-normal">
      <ListRowContent leading={face} title={title} accessory={accessory} meta={meta} subtitle={subtitle} trailing={trailing} />
    </button>
  )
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
  useEffect(() => { list?.querySelector('[role=option][data-selected]')?.scrollIntoView?.({ block: 'nearest' }) }, [list, selected])
}

/** A conversation's face as its sidebar row draws it: a group's (initials or picture), a topic's mark, a 1:1's peer. */
export const ChatFace = observer(function ChatFace({ chatId, name, topic, peerId, size = 'sm' }: { chatId: string; name: string; topic?: boolean; peerId?: string | null; size?: AvatarProps['size'] }) {
  const picture = useChatSummariesSelect((summaries) => summaries.get(chatId)?.avatar ?? null)
  const px = typeof size === 'number' ? size : AVATAR_PX[size]
  if (topic) return <span className="grid shrink-0 place-items-center" style={{ width: px, height: px }}><MessageSquare size={13} className="text-foreground/45" /></span>
  if (peerId) return <PersonFace userId={peerId} name={name} size={size} />
  return <Avatar variant="group" name={name} seed={chatId} avatarUrl={picture} size={px} />
})

/** A person's or an agent's face, as their row and their messages draw it. */
export const PersonFace = observer(function PersonFace({ userId, name, size = 'sm' }: { userId: string; name: string; size?: AvatarProps['size'] }) {
  const identity = useAvatarIdentity(userId)
  return <Avatar name={identity?.display_name ?? name} avatarUrl={identity?.avatar} seed={userId} size={size} isAgent={identity?.type === 'agent'} />
})

/** A task's face, as its row in the one list draws it: its agent's, with its status. */
export const SessionFace = observer(function SessionFace({ sessionId }: { sessionId: string }) {
  const entry = sidebarStore.placement.nodeById.get(sessionId)?.item
  return <SessionAvatar agentId={sessionAgentBindings.bindingFor(sessionId)?.agentUserId} sessionId={sessionId} presentation={entry?.presentation ?? null} size={AVATAR_PX.sm} />
})
