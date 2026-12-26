/**
 * @@@list-view - my list as it is drawn and as it is stored: each conversation's cell into one row, in one order. A row
 * is worked out from its cell alone, so what is on screen never depends on which answer came first, and nothing is
 * merged here: what I set or read here is in the cell too (@@@mine).
 */
import { replaceEqualDeep } from '@tanstack/react-query'
import type { ChatCallPreview, ChatItem } from '@gugu/core/shared/types/chat'
import { compareChatsByActivityDesc, fallbackChatName } from '@gugu/core/shared/ui/chatModels'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import { shownActivity } from '@gugu/core/shared/chat-list/attention'
import { composerCardLine } from '../composerCardCopy'
import { sendGroupPreview } from '../sendGroupPreview'
import type { CellTable } from './cells'
import { isListed, lineOf, readTo, settingsOf, type Conversation, type Preview } from '@gugu/core/shared/chat-list/conversation'
import { aliasKey } from './listAnswers'

const word = (raw: Preview, field: string): string | null => typeof raw[field] === 'string' ? raw[field] as string : null
const number = (raw: Preview, field: string): number | null => typeof raw[field] === 'number' ? raw[field] as number : null

/** A message's line in the list. `quoted`: the line of one that quotes a message or a widget, once its label is read. */
function messageLine(raw: Preview, quoted: string | null | undefined): string | null {
  const line = quoted ?? word(raw, 'preview')
  return line === null ? null : composerCardLine(line)
}

type Quotes = ReadonlyMap<string, string | null>

/** The last thing that happened in it: a message, or my own turn with an agent of mine, which shows no words. A sticker
 * is said as an image, not by its file's name: the server marks it (`is_sticker`). */
function activityOf(c: Conversation, preview: Preview | null, quotes: Quotes): Pick<ChatItem,
  'last_message_at' | 'last_message_preview' | 'last_message_notice' | 'last_message_send_group_size' | 'last_message_is_sticker' | 'native_personal_activity_at'> {
  const { own, shown, at } = shownActivity(c, preview)
  if (!shown && own) {
    return { last_message_at: at, last_message_preview: null, last_message_notice: null, last_message_send_group_size: null, native_personal_activity_at: own }
  }
  return {
    last_message_at: at, last_message_preview: shown && messageLine(shown, quotes.get(shown.id)),
    // A system row says itself in the viewer's language.
    last_message_notice: shown && parseSystemNotice(shown as unknown as Parameters<typeof parseSystemNotice>[0]),
    last_message_send_group_size: shown && number(shown, 'send_group_size'), native_personal_activity_at: own,
    ...(shown?.is_sticker === true ? { last_message_is_sticker: true } : {}),
  }
}

const callOf = (chatId: string, call: Preview | null): ChatCallPreview | null => call && {
  chat_id: chatId, message_id: call.id, seq: call.seq, created_at: call.created_at,
  preview: sendGroupPreview(number(call, 'send_group_size')) ?? composerCardLine(word(call, 'preview') ?? ''),
  ...(call.is_sticker === true ? { is_sticker: true } : {}),
}

/** A listed conversation's row. A direct one whose other side is not known yet has its row too, with no name. */
export function rowOf(c: Conversation, alias: (key: string) => string | null, quotes: Quotes): ChatItem | null {
  if (!isListed(c) || !c.chat) return null
  const chat = c.chat.value, line = lineOf(c), settings = settingsOf(c)
  const mine = chat.kind === 'topic' ? null : alias(aliasKey({ chat_id: c.id, peer_user_id: c.peer_user_id }))
  return {
    id: c.id, public_id: chat.public_id, kind: chat.kind, status: chat.status, created_at: chat.created_at,
    name: chat.kind === 'dm' ? '' : chat.name ?? fallbackChatName(chat.kind), avatar: chat.avatar_url,
    peer_user_id: c.peer_user_id, peer_alias: chat.kind === 'dm' ? mine : null, alias: chat.kind === 'group' ? mine : null,
    ...activityOf(c, line.preview, quotes), native_personal_activity_revision: c.seat.activity?.value.revision,
    ...(chat.kind !== 'dm' && line.first_unread && !line.calls ? { unread_span: ordinaryUnread(c, line.first_unread.seq) } : {}),
    first_unread: line.first_unread, calls: line.calls, first_call: line.first_call, latest_call: callOf(c.id, line.latest_call),
    pinned_message_id: chat.pinned_message_id, last_read_seq: readTo(c), next_message_seq: line.latest_seq + 1,
    ...settings, is_muted: settings.notification_level === 'none',
    my_role: chat.kind === 'dm' ? undefined : c.seat.role?.value ?? null, source_chat_id: chat.source_chat_id,
  }
}

/** New pushes change only the live part. A visible badge can keep its snapshot answer until the list replaces it. */
function ordinaryUnread(c: Conversation, first: number) {
  const from = Math.max(first, readTo(c) + 1)
  const through = c.base?.latest_seq ?? 0
  const live = c.tail.filter(m => !m.mine && m.seq >= from && m.seq > through).map(m => m.send_group_id)
  // The snapshot names the only unread message. Its send id can cover files in the tail too.
  const last = c.base?.preview
  if (first === through && first === from && last?.seq === first) {
    live.unshift(word(last, 'send_group_id'))
    return { chatId: c.id, first: from, through: from - 1, live }
  }
  return { chatId: c.id, first: from, through, live }
}

/** Puts `row` where its last activity belongs. */
function insert(rows: ChatItem[], row: ChatItem): void {
  let low = 0, high = rows.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (compareChatsByActivityDesc(rows[middle]!, row) <= 0) low = middle + 1
    else high = middle
  }
  rows.splice(low, 0, row)
}

export function createListView(at: {
  table: CellTable
  /** The lines of messages that quote something, their labels read. */
  quote: (previews: readonly Preview[]) => Promise<Array<string | null>>
  /** The list as it is now. A row that did not change is the object it was. */
  publish: (rows: ChatItem[]) => void
  /** These conversations' cells, or my names for them, changed: to disk, or off it (null). */
  store: (cells: ReadonlyMap<string, { value: Conversation; alias: string | null } | null>) => void
  /** Out of the list and still to be stored. */
  keeps: (id: string) => boolean
}) {
  const { table } = at
  let rows: ChatItem[] = []
  /** Which conversations a name of mine is drawn in. */
  const named = new Map<string, Set<string>>()
  const changed = new Set<string>()
  const quotes = new Map<string, string | null>()
  let waiting = false
  let stopped = false
  const alias = (key: string): string | null => (table.fact(key) as string | null | undefined) ?? null

  function noteName(c: Conversation): void {
    if (!c.peer_user_id) return
    const key = aliasKey({ chat_id: c.id, peer_user_id: c.peer_user_id })
    named.set(key, (named.get(key) ?? new Set()).add(c.id))
  }

  /** A quoted message is drawn as the server wrote it until its label is read. */
  function readQuotes(shown: readonly Preview[]): void {
    const unread = shown.filter(preview => word(preview, 'preview_source') !== null && !quotes.has(preview.id))
    if (!unread.length) return
    for (const preview of unread) quotes.set(preview.id, null)
    void at.quote(unread).then((lines) => {
      const ids = new Set(unread.flatMap((preview, i) => { const line = lines[i] ?? null; quotes.set(preview.id, line); return line === null ? [] : [preview.id] }))
      mark(table.listed().filter(c => ids.has(lineOf(c).preview?.id ?? '')).map(c => c.id))
    }, () => { for (const preview of unread) quotes.delete(preview.id) })
  }

  function flush(): void {
    waiting = false
    if (stopped || changed.size === 0) return
    const previous = new Map(rows.filter(row => changed.has(row.id)).map(row => [row.id, row]))
    const next = rows.filter(row => !changed.has(row.id))
    const cells = new Map<string, { value: Conversation; alias: string | null } | null>(), previews: Preview[] = []
    let moved = previous.size > 0
    for (const id of changed) {
      const c = table.get(id)
      cells.set(id, c && (isListed(c) || at.keeps(id)) ? { value: c, alias: alias(aliasKey({ chat_id: id, peer_user_id: c.peer_user_id })) } : null)
      if (!c) continue
      noteName(c)
      const row = rowOf(c, alias, quotes)
      if (!row) continue
      const preview = lineOf(c).preview
      if (preview) previews.push(preview)
      const held = previous.get(id)
      insert(next, held ? replaceEqualDeep(held, row) : row)
      moved = true
    }
    changed.clear()
    at.store(cells)
    if (moved && !(next.length === rows.length && next.every((row, i) => row === rows[i]))) {
      rows = next
      at.publish(rows)
    }
    readQuotes(previews)
  }

  function mark(keys: Iterable<string>): void {
    for (const key of keys) {
      if (table.get(key)) changed.add(key)
      else if (key.startsWith('alias:group:')) changed.add(key.slice('alias:group:'.length))
      else for (const id of named.get(key) ?? []) changed.add(id)
    }
    if (waiting || changed.size === 0) return
    waiting = true
    queueMicrotask(flush)
  }

  const stop = table.subscribe(mark)
  mark(table.all().map(c => c.id))
  return {
    /** What was written so far, drawn now: before something is said about it. */
    flush,
    /** Whether it is to be stored changed, and nothing in its cell. */
    mark,
    rows: (): readonly ChatItem[] => rows,
    stop(): void { flush(); stopped = true; stop() },
  }
}
