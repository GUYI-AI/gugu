import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isPendingDelivery } from '@gugu/core/shared/ui/systemNotice'

// @@@chat-window (#504) - cap the in-memory message window. A long-open chat (realtime appending all
// @@@small-window (#946 回港 #4644/#5b) - cap initial render/cache to ~tens, not hundreds:Virtuoso 首屏过取
// 几百条导致卡顿,首屏窗口降到 ~tens(at-tail render/cache cap;MAX_WINDOW 随之 120)。
export const MESSAGE_WINDOW = 40
// @@@chat-isolation - when scrolled up reading older history (loadOlder), allow the
// list to grow up to MAX_WINDOW. ChatHistoryWindow moves this bounded range in both directions,
// preserving retained message indices. Non-active chats trim to MESSAGE_WINDOW; the active window opens
// at MESSAGE_WINDOW and stays there while following the tail (see @@@tail-window in chatHistoryWindow.ts).
export const MAX_WINDOW = MESSAGE_WINDOW * 3
export const OLDER_PAGE = 60
// @@@small-window (#946 回港 #4644/#5b) - cold-open 只取这么多(vs getMessages 默认 60),约束首屏请求+渲染到
// ~tens。hasMoreOlder 以此为准(取满一整页 ⇒ 还有更旧)。loadOlder/toggleReaction 走默认,不受影响。
export const INITIAL_PAGE = 30
// @@@msg-cache-incremental (#621) - max NEW messages fetched in one incremental gap-heal (seq > maxSeq).
// A chat away for a long time could accrue many; page ceiling matches the older-history page.

/** The rows of a window the list draws: settled, and not a row it hides (pending-delivery notices, chatRows.ts). */
export const drawnRowCount = (rows: readonly MessageItem[]): number => rows.filter(row => row.seq > 0 && !isPendingDelivery(row)).length

/**
 * @@@drawn-window - Keep at most `limit` rows the list draws, taken from `edge` (unsent rows, seq < 1, always stay and take their
 * places). Rows the list does not draw ride along free, between and beyond the kept ones: the cap is for what is laid out, and
 * counted, a run of hidden notices filled the window and left the reader a few rows with nothing to scroll and no history above.
 */
export function boundRows(rows: MessageItem[], limit: number, edge: 'head' | 'tail' = 'tail'): MessageItem[] {
  const pending = rows.filter(row => row.seq < 1).length
  const drawn = rows.filter(row => row.seq > 0 && !isPendingDelivery(row))
  const capacity = Math.max(0, limit - pending)
  if (drawn.length <= capacity) return rows
  const cut = capacity === 0 ? null : edge === 'head' ? drawn[capacity - 1]!.seq : drawn[drawn.length - capacity]!.seq
  return rows.filter(row => row.seq < 1 || (cut !== null && (edge === 'head' ? row.seq <= cut : row.seq >= cut)))
}

export const trimToMessageWindow = (messages: MessageItem[]): MessageItem[] => boundRows(messages, MESSAGE_WINDOW)

// 窗口(缓存)已落定行的最大 seq。seq 从 1 起(004_chat_extensions.sql:next_message_seq DEFAULT 1、
// RETURNING next-1),所以 0 = 「没有已验证尾」;乐观行(seq<0)不参与。
export function maxMainlineSeq(rows: readonly MessageItem[] | undefined): number {
  let max = 0
  for (const m of rows ?? []) if (m.seq > max) max = m.seq
  return max
}
