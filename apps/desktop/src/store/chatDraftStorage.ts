import type { ReplySource } from '@gugu/core/shared/replyDelivery'
import { rendererLogger } from '../lib/log'
import { clearViewState, readPanelEntries, readViewState, writeViewState, type ViewPanel } from '../lib/viewStateTable'
import { viewStateCache } from '../session/renderer/lib/stores/view-state-cache'

// #2383 群聊 / 私聊的输入框草稿(文字 + 选中的 @ + 引用和悄悄话对象)落在本机,按账号隔离:整页重载、重启后还在;发出或清空后删掉。
// 存在视图状态表里(lib/viewStateTable,面板 `draft`,条数和大小有上限,见 view-state-models.ts),账号的界面画出来之前就读好了。
// 排队的附件是 File,存不进去,只在内存里跟着会话切换走(#1872),重载后不在。
const log = rendererLogger('chat/draft-storage')

type StoredDraftMention = { userId: string; displayName: string }
/** The message a draft answers: which one, and who may read the answer. */
export type StoredDraftQuote = { messageId?: string; source?: ReplySource }
/**
 * One chat's draft, kept and written whole. `whisper`: the member to whisper to, or `false` once a reply to a
 * whisper was made public.
 */
export type DraftRecord<Quote extends StoredDraftQuote = StoredDraftQuote, Mention extends StoredDraftMention = StoredDraftMention> = {
  text?: string; mentions?: Mention[]; quote?: Quote; whisper?: string | false
}
type Entry = DraftRecord & { text: string; mentions: StoredDraftMention[] }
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
export function readChatDrafts(accountId: string | null): Record<string, DraftRecord> {
  const drafts: Record<string, DraftRecord> = {}
  if (!accountId) return drafts
  for (const [chatId, { text, mentions, quote, whisper }] of readPanelEntries<Entry>('draft', accountId)) {
    // Drafts of a task (`task:…`) or of the account itself (`account:…`) are not a chat's.
    if (chatId.includes(':')) continue
    drafts[chatId] = {
      // @ picks without words mean nothing to restore (the composer drops them too).
      ...(text ? { text, ...(mentions?.length ? { mentions } : {}) } : {}),
      ...(quote ? { quote } : {}),
      ...(whisper !== undefined ? { whisper } : {}),
    }
  }
  return drafts
}

const audienceOf = ({ quote, whisper }: Partial<Entry>) => JSON.stringify([quote, whisper])

/** Store a chat's draft as it now is; an empty one leaves the table. */
export function writeChatDraft(accountId: string | null, chatId: string, { text = '', mentions = [], quote, whisper }: DraftRecord): void {
  if (!accountId) return
  const draft = draftOf(accountId, chatId)
  if (!text && !mentions.length && !quote && whisper === undefined) return clearViewState(draft)
  const next: Entry = {
    text,
    mentions: mentions.map(({ userId, displayName }) => ({ userId, displayName })),
    // Never the quoted words: they are read from the message itself, so a draft stays small and shows it as it is now.
    quote: quote && {
      messageId: quote.messageId,
      ...(quote.source ? { source: { sender_user_id: quote.source.sender_user_id, to_user_ids: quote.source.to_user_ids, is_whisper: quote.source.is_whisper } } : {}),
    },
    whisper,
  }
  const stored = readViewState<Entry>(draft)
  // The stored copy is never for another audience than the draft's: a change of audience replaces it.
  if (audienceOf(stored) !== audienceOf(next)) clearViewState(draft)
  else if (JSON.stringify(next) === JSON.stringify(stored)) return
  writeViewState<Entry>(draft, next)
}
