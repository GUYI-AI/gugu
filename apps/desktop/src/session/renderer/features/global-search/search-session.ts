import { useSyncExternalStore } from 'react'
import { commandRegistry } from '@renderer/lib/commands/registry'
import { clearViewState, readViewState, takeLegacyLocalStorageForAccount, writeViewState, type ViewPanel } from '@/lib/viewStateTable'

/** The quick filters, each asked of the database: a picture or video, any other file, a link, one that @-mentions me, or one I starred. */
export type SearchKind = 'media' | 'file' | 'link' | 'mention' | 'starred'

/** A scope that narrows the search: one conversation, one local task, one sender, or one kind of message. */
export type SearchChip =
  | { kind: 'in'; chatId: string; contentOnly?: true }
  | { kind: 'in-task'; taskId: string; title: string }
  | { kind: 'from'; userId: string; name: string }
  | { kind: 'type'; type: SearchKind }

/** The filter row: everything, chat messages, task content, or files sent in chats. */
export type SearchFacet = 'all' | 'message' | 'task' | 'file'

export interface SearchSession {
  text: string
  chips: SearchChip[]
  facet: SearchFacet
  /** The highlighted result (null: the first one); the opened one, kept while the panel is reopened as it was left. */
  selectedId: string | null
  /** Read the scoped star results through this sequence, even if the selected row is beyond the first page. */
  throughSeq?: number
}

const EMPTY: SearchSession = { text: '', chips: [], facet: 'all', selectedId: null }
let session = EMPTY
const listeners = new Set<() => void>()

export function updateSearchSession(change: Partial<SearchSession>): void {
  session = { ...session, ...change }
  if (change.throughSeq === undefined && (change.text !== undefined || change.chips)) delete session.throughSeq
  for (const listener of listeners) listener()
}

export function readSearchSession(): SearchSession {
  return session
}

export function useSearchSession(): SearchSession {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, readSearchSession)
}

/** Start a fresh search with this text and scope, without opening anything. */
export function resetSearchSession(options: Partial<Pick<SearchSession, 'text' | 'chips' | 'selectedId' | 'throughSeq'>> = {}): void {
  updateSearchSession({ ...EMPTY, ...options })
}

/**
 * Every entry point opens this one panel: the sidebar box, Mod+Shift+F, the quick switcher's last row, and every search
 * inside a conversation (⌘F, the header's and settings' 「搜索聊天记录」, a member's 「查找 TA 的消息」), which come
 * scoped with an in: chip the user can remove. The panel's host answers app.searchPanel: the task workspace's modal,
 * or the sheet on the phone shell and wherever there is no workspace.
 */
export function openGlobalSearch(options: Partial<Pick<SearchSession, 'text' | 'chips' | 'selectedId' | 'throughSeq'>> = {}): void {
  resetSearchSession(options)
  if (!commandRegistry.dispatch('app.searchPanel')) throw new Error('No global search panel is mounted')
}

/** Mod+Shift+F outside a task, and back from a result on the phone: the panel as it was left, query, scope and selection kept. */
export function reopenGlobalSearch(): void {
  if (!commandRegistry.dispatch('app.searchPanel')) throw new Error('No global search panel is mounted')
}

/**
 * Mod+Shift+F. In a task it searches that task: an in-task chip the user can remove, the words kept when the last search
 * already was this task's. Elsewhere (a group too: no in: chip there) it reopens the last search as it was left.
 */
export function searchFromShortcut(task: { taskId: string; title: string } | null): void {
  if (!task || session.chips.some((chip) => chip.kind === 'in-task' && chip.taskId === task.taskId)) return reopenGlobalSearch()
  openGlobalSearch({ chips: [{ kind: 'in-task', ...task }] })
}

const RECENT_MAX = 5
/** Where recent words are kept: one conversation (「最近在这里搜过」), or EVERYWHERE for a search with none in scope. */
export const EVERYWHERE = '*'
// Per account and scope, view state (lib/viewStateTable). Kept in localStorage before, one record for every scope and no
// account (`gugu.globalSearch.recent`): moved over once into the last signed-in account.
const recentOf = (scope: string): ViewPanel => ({ conversation: scope, panel: 'search-recent' })
takeLegacyLocalStorageForAccount((key) => key === 'gugu.globalSearch.recent', (_, raw, account) => {
  for (const [scope, words] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) {
    if (Array.isArray(words)) writeViewState({ ...recentOf(scope), account }, { words: words.filter((word): word is string => typeof word === 'string').slice(0, RECENT_MAX) })
  }
})
/** The last words searched in this scope whose result was opened, newest first (this device only). */
export function recentSearches(scope: string): string[] {
  return readViewState<{ words: string[] }>(recentOf(scope)).words ?? []
}
export function rememberSearch(scope: string, text: string): void {
  writeViewState(recentOf(scope), { words: [text, ...recentSearches(scope).filter((old) => old !== text)].slice(0, RECENT_MAX) })
}
export function forgetSearches(scope: string): void {
  clearViewState(recentOf(scope))
}

/** Search one conversation (optionally one sender's messages in it): the global panel, scoped by removable chips. */
export function searchInChat(chatId: string, from?: { userId: string; name: string }): void {
  openGlobalSearch({ chips: from ? [{ kind: 'in', chatId }, { kind: 'from', ...from }] : [{ kind: 'in', chatId }] })
}

/** Open the conversation's finder at the bubble the reader chose, with its other stars in time order. */
export function searchStarredMessage(message: { chat_id: string; id: string; seq: number }): void {
  openGlobalSearch({ chips: [{ kind: 'in', chatId: message.chat_id }, { kind: 'type', type: 'starred' }],
    selectedId: `m:${message.id}`, throughSeq: message.seq })
}
