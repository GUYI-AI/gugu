import { isGuguSilence } from '@gugu/core/local/agent/silenceMarker';
import type { TranscriptMessage, TranscriptTurn } from '../acp/client';

/** Provider message identity survives the different live/history turn prefixes. Never match by text. */
export function nativeMessageKey(id: string): string {
  const key = id.split(':message:').at(-1)!;
  return /^(?:msg_[A-Za-z0-9_-]+|[0-9a-f]{8}-[0-9a-f-]{27,})$/i.test(key) ? key : id;
}
/** Extend the legacy single-marker rule only for plain agent replies, not typed input or rich messages. */
export function hasNativeMessageText(item: TranscriptMessage): boolean {
  const text = item.text.trim();
  if (!text || text === '[NO_REPLY]') return false;
  const plainReply = item.role === 'assistant' && !item.ownerNotification && !item.attachments?.length
    && !item.annotations?.length && !item.content?.some(block => block.type !== 'text');
  return !plainReply || !isGuguSilence(text);
}

export function nativeReplyKeys(turn: TranscriptTurn): string[] {
  return turn.items.flatMap(item => item.kind === 'message' && item.role === 'assistant' && hasNativeMessageText(item)
    ? [item.id] : []);
}

// 🔴 严禁提出、使用「轮的归属」（谁发起的那一轮）这个概念，见 @@@no-turn-ownership（personal-conversation.ts）。
export type NativeOwnerNotice = { id: string; at: number; text: string };
/** `at`: when the reply's turn started (a revert drops replies from its point on); absent on entries kept from before. */
export type NativeReadJournal = Record<string, { read: boolean; aliases: string[]; notifyOwner?: true; notice?: NativeOwnerNotice; at?: number }>;
export const unreadNativeMessages = (journal: NativeReadJournal): string[] => Object.keys(journal).filter(id => !journal[id]!.read);
export const unreadOwnerNotifications = (journal: NativeReadJournal): string[] => Object.keys(journal).filter(id => journal[id]!.notifyOwner && !journal[id]!.read);
export function nativeReadAliases(journal: NativeReadJournal): Record<string, string> {
  const values = new Map<string, string | null>();
  for (const [key, value] of Object.entries(journal)) for (const alias of value.aliases) {
    values.set(alias, values.has(alias) && values.get(alias) !== key ? null : key);
  }
  return Object.fromEntries([...values].filter((entry): entry is [string, string] => entry[1] !== null));
}
export function addNativeReplies(journal: NativeReadJournal, keys: readonly string[], aliases: ReadonlyMap<string, string> = new Map(), notifications: ReadonlyMap<string, NativeOwnerNotice | undefined> = new Map(), at?: number): NativeReadJournal {
  const next = { ...journal };
  for (const key of keys) {
    const entry = next[key] ?? { read: false, aliases: [...new Set([key, nativeMessageKey(key), aliases.get(key) ?? key])], ...(at !== undefined ? { at } : {}) };
    next[key] = notifications.has(key) && !entry.read
      ? { ...entry, notifyOwner: true, notice: notifications.get(key) }
      : entry;
  }
  return next;
}
export function seeNativeReplies(journal: NativeReadJournal, visible: readonly string[]): NativeReadJournal {
  const aliases = nativeReadAliases(journal);
  const seen = new Set(visible.map(id => Object.hasOwn(journal, id) ? id : aliases[nativeMessageKey(id)]).filter(Boolean));
  const next = { ...journal };
  for (const key of seen) {
    if (!key) continue;
    const entry = { ...journal[key]!, read: true };
    delete entry.notice;
    next[key] = entry;
  }
  return next;
}
