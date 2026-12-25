import type { ReplySource } from '@gugu/core/shared/replyDelivery'
import { rendererLogger } from '../lib/log'
import { clearViewState, readPanelEntries, readViewState, writeViewState, type ViewPanel } from '../lib/viewStateTable'
import { viewStateCache } from '../session/renderer/lib/stores/view-state-cache'

// #2383 群聊 / 私聊的输入框草稿(文字 + 选中的 @ + 引用和悄悄话对象)落在本机,按账号隔离:整页重载、重启后还在;发出或清空后删掉。
// 存在视图状态表里(lib/viewStateTable,面板 `draft`,条数和大小有上限,见 view-state-models.ts),账号的界面画出来之前就读好了。
// 排队的附件是 File,存不进去,只在内存里跟着会话切换走(#1872),重载后不在。
const log = rendererLogger('chat/draft-storage')

type StoredDraftMention = { userId: string; displayName: string }
/** What a reply needs to keep its audience: whom it answers, and the words an excerpt carries. */
export type StoredDraftQuote = { messageId?: string; senderName: string; content: string; originalContent?: string | null; source?: ReplySource }
type Entry = { text: string; mentions: StoredDraftMention[]; quote?: StoredDraftQuote; whisperTo?: string }
const draftOf = (accountId: string, chatId: string): ViewPanel => ({ conversation: chatId, panel: 'draft', account: accountId })

function isMention(value: unknown): value is StoredDraftMention {
  return !!value && typeof (value as StoredDraftMention).userId === 'string' && typeof (value as StoredDraftMention).displayName === 'string'
}

// Drafts kept in localStorage before the table (`gugu.chat-draft:<account>/<chat>`): moved over once, when
// the table has its entries (before anything of the account renders), then removed there.
const LEGACY_PREFIX = 'gugu.chat-draft:'
viewStateCache.whenHeld(() => {
  if (typeof localStorage === 'undefined') return
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((key): key is string => !!key?.startsWith(LEGACY_PREFIX))
  const moved: string[] = []
  for (const key of keys) {
    const [accountId, ...chat] = key.slice(LEGACY_PREFIX.length).split('/')
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? '') as Partial<Entry>
      if (!accountId || !chat.length || typeof value.text !== 'string' || !Array.isArray(value.mentions) || !value.mentions.every(isMention)) throw new Error('malformed')
      const draft = draftOf(accountId, chat.join('/'))
      if (value.text && !readViewState<Entry>(draft).text) writeViewState<Entry>(draft, { text: value.text, mentions: value.mentions })
      moved.push(key)
    } catch {
      log.error({ key }, 'stored chat draft is malformed; it is left in place and not restored')
    }
  }
  // Once all are in, every old key goes: the table holds what its caps allow (beyond 32 drafts or 96 KB the oldest drop,
  // as for any draft). Keeping the rest would only move them in again next start and push out others.
  for (const key of moved) localStorage.removeItem(key)
})

/** This account's stored drafts, by chat id. No account (signed out / inactive) = nothing stored. */
export function readChatDrafts(accountId: string | null): {
  texts: Record<string, string>; mentions: Record<string, StoredDraftMention[]>
  quotes: Record<string, StoredDraftQuote>; whispers: Record<string, string>
} {
  const texts: Record<string, string> = {}, mentions: Record<string, StoredDraftMention[]> = {}
  const quotes: Record<string, StoredDraftQuote> = {}, whispers: Record<string, string> = {}
  if (!accountId) return { texts, mentions, quotes, whispers }
  for (const [chatId, entry] of readPanelEntries<Entry>('draft', accountId)) {
    // Drafts of a task (`task:…`) or of the account itself (`account:…`) are not a chat's.
    if (chatId.includes(':')) continue
    if (entry.quote) quotes[chatId] = entry.quote
    if (entry.whisperTo) whispers[chatId] = entry.whisperTo
    // @ picks without words mean nothing to restore (the composer drops them too).
    if (!entry.text) continue
    texts[chatId] = entry.text
    if (entry.mentions?.length) mentions[chatId] = entry.mentions
  }
  return { texts, mentions, quotes, whispers }
}

/** Only what decides the audience and the excerpt goes to disk, never the whole quoted message. */
export function storedDraftQuote({ messageId, senderName, content, originalContent, source }: StoredDraftQuote): StoredDraftQuote {
  return {
    messageId, senderName, content,
    // After a restart only whether the words are an excerpt matters (contentWithQuote), not the whole original.
    originalContent: originalContent != null && originalContent !== content ? '' : originalContent,
    ...(source ? { source: { sender_user_id: source.sender_user_id, to_user_ids: source.to_user_ids, is_whisper: source.is_whisper } } : {}),
  }
}

/** Write one field of a chat's stored draft (null removes a quote or a whisper); the entry goes once nothing is left. */
export function writeChatDraft(accountId: string | null, chatId: string, patch: Partial<Omit<Entry, 'quote' | 'whisperTo'>> & { quote?: StoredDraftQuote | null; whisperTo?: string | null }): void {
  if (!accountId) return
  const draft = draftOf(accountId, chatId)
  const stored = readViewState<Entry>(draft)
  const next = { text: '', mentions: [] as StoredDraftMention[], ...stored, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) } as Entry
  // The table merges: a field leaves the stored entry only when the patch names it as undefined.
  next.quote ||= undefined
  next.whisperTo ||= undefined
  if (!next.text && !next.mentions.length && !next.quote && !next.whisperTo) clearViewState(draft)
  else if (JSON.stringify(next) !== JSON.stringify({ text: '', mentions: [], ...stored })) writeViewState<Entry>(draft, next)
}
