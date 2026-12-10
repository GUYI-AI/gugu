import { messageItemFromRow, MESSAGES_VIEW_SELECT, type RawMessageRow } from '@gugu/core/cloud/messageItem'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isPendingDelivery } from '@gugu/core/shared/ui/systemNotice'
import type { UnreadLocator } from '../chatUnreadLocator'
import { applyMessageOverlays } from '../chatMessageRevalidation'
import { chatDb } from '../supabase'
import { UNREAD_LOCATOR_ANCHOR_PAGE, UNREAD_LOCATOR_FORWARD_PAGE } from '../chatUnreadLocatorWindow'
import { heldMessageEv, ingestMessagePage } from '../messageIngest'

type UnreadLocatorWindowPages = {
  anchorHidden?: true
  /** `seq <= 锚点` 的最近一页，正序；已在本机隐藏的锚点会被滤掉。 */
  anchorRows: MessageItem[]
  /** `seq > 锚点` 的最早一页，正序。 */
  forwardRows: MessageItem[]
  /** forward 查询的**原始行数**没取满它的 limit ⇒ 锚点之后已取尽 ⇒ 窗口够到 stream 尾部。 */
  reachedTail: boolean
  /** 这条 stream 对本人可见的**最大 seq**：read cursor 的上界，与窗口取到哪儿无关（#6089）。 */
  tailSeq: number
}

// 三个查询（锚点页 / forward 页 / 尾部）逐字共用这条边界：尾部若按另一套算，会把看不见的消息标成已读。
function streamVisibilityFilter(chatId: string, userId: string, select: string) {
  const query = chatDb.from('messages_view').select(select)
    .eq('chat_id', chatId).is('deleted_at', null)
    .not('deleted_for_user_ids', 'cs', JSON.stringify([userId]))
  return query.is('thread_root_id', null).eq('is_imported_history_root', false)
}

const UNREAD_COUNT_LIMIT = 100
const COUNT_PAGE_SIZE = 128
const UNREAD_COUNT_FIELDS = 'id,seq,sender_user_id,via_webhook,reply_to_sender_user_id,to_user_ids,content_type,client_message_id,send_group_id'

/** Count the units that can actually appear in this opening, not gaps in seq.
 * A send containing several files is a single visible unit. */
export function addUnreadOpeningUnits(rows: readonly RawMessageRow[], viewer: string, seen: Set<string>): void {
  for (const row of rows) {
    if (seen.size >= UNREAD_COUNT_LIMIT) return
    if (typeof row.id !== 'string' || !row.id || row.sender_user_id === viewer) continue
    const sender = typeof row.sender_user_id === 'string' ? row.sender_user_id : null
    const callsViewer = Array.isArray(row.to_user_ids) && row.to_user_ids.some(id => id === viewer || id === '*')
      || row.reply_to_sender_user_id === viewer
    if (!sender && !(typeof row.via_webhook === 'string' && callsViewer)) continue
    if (isPendingDelivery({ id: row.id, sender_user_id: sender, content_type: row.content_type === 'system' ? 'system' : 'text',
      client_message_id: typeof row.client_message_id === 'string' ? row.client_message_id : null })) continue
    seen.add(typeof row.send_group_id === 'string' && row.send_group_id ? 'album:' + row.send_group_id : 'row:' + row.id)
  }
}

/** The account read watermark can advance while the view opens at the tail.
 * Count what was unread at capture time, with the same authorized main-stream
 * visibility as jumps; never fetch message bodies or rows outside that range. */
export async function countUnreadAtOpening(chatId: string, viewer: string, from: number, until: number, current: () => boolean): Promise<number> {
  const seen = new Set<string>()
  let after = from - 1
  while (current() && after < until - 1 && seen.size < UNREAD_COUNT_LIMIT) {
    const visible = streamVisibilityFilter(chatId, viewer, UNREAD_COUNT_FIELDS)
    // Supabase Auth IDs are UUIDs. Filter own rows out at the source on a
    // normal account; do not interpolate an arbitrary value in OR syntax.
    const people = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(viewer)
      ? visible.or(`sender_user_id.neq.${viewer},via_webhook.not.is.null`) : visible
    const { data, error } = await people.gt('seq', after).lt('seq', until).order('seq').limit(COUNT_PAGE_SIZE)
    if (error) throw error
    const rows = (data ?? []) as RawMessageRow[]
    addUnreadOpeningUnits(rows, viewer, seen)
    if (rows.length < COUNT_PAGE_SIZE) break
    const last = Number(rows.at(-1)?.seq)
    if (!Number.isSafeInteger(last) || last <= after) throw new Error('Unread count page did not advance')
    after = last
  }
  return seen.size
}

// 一条 stream 的一页。rowCount 与 items 分开报：messageItemFromRow 丢掉畸形行，拿映射后的条数判
// 「取没取满」会把满页误读成短页（#4258 review）。
async function readLocatorStreamPage(
  chatId: string,
  locator: UnreadLocator,
  userId: string,
  page: { direction: 'anchor' | 'forward'; limit: number },
): Promise<{ items: MessageItem[]; rowCount: number }> {
  const ascending = page.direction === 'forward'
  const scoped = streamVisibilityFilter(chatId, userId, MESSAGES_VIEW_SELECT)
  const query = ascending ? scoped.gt('seq', locator.message_seq) : scoped.lte('seq', locator.message_seq)
  const ev = await heldMessageEv(userId, chatId)
  const { data, error } = await query.order('seq', { ascending }).limit(page.limit)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as RawMessageRow[]
  const items = rows
    .map((row) => messageItemFromRow(row, userId))
    .filter((message): message is MessageItem => message !== null)
  // Membership and legacy visibility are server facts. The device may subsequently hide the anchor from this page.
  if (!ascending && !items.some(row => row.id === locator.message_id && row.seq === locator.message_seq)) {
    throw new Error(`Unread locator message ${locator.message_id} is not visible in ${chatId}`)
  }
  const ordered = ascending ? items : items.reverse()
  const stored = await ingestMessagePage(userId, ordered, ev, chatId, page.limit,
    ascending ? undefined : locator.message_seq + 1, ascending ? locator.message_seq : undefined,
    null, rows.length)
  return { items: stored, rowCount: rows.length }
}

// @@@6089 read cursor 的上界（一次 1 行查询，理由见 chatUnreadLocatorWindow.ts 文件头）。
// ❌ 不拿 `chats.next_message_seq-1` 顶替：它还计入本人看不见的消息（whisper / 已删 / 导入历史 root）。
async function readStreamTailSeq(chatId: string, userId: string): Promise<number> {
  const { data, error } = await streamVisibilityFilter(chatId, userId, 'seq').order('seq', { ascending: false }).limit(1)
  if (error) throw new Error(error.message)
  // web 目标下 `select('seq')` 推不出 `{ seq: number }` ⇒ 先过 unknown 再当场验；❌ 别退回 0（水位会悄悄回退）。
  const seq = Number(((data ?? []) as unknown as Array<{ seq?: unknown }>)[0]?.seq)
  if (!Number.isFinite(seq)) throw new Error(`Chat ${chatId} has no visible tail`)
  return seq
}

/**
 * locator 打开要的整扇窗口：锚点两侧各一页有界数据（锚点是窗口下界，不是上界 —— 见 #4258，规则在
 * chatUnreadLocatorWindow.ts 的文件头）。两页按锚点互补切分同一条可见性边界，所以拼起来必然连续；
 * 校验只做一次，overlay 也只对合并后的窗口取一次（而不是每页各来一趟）。
 */
export async function getUnreadLocatorWindow(
  chatId: string,
  locator: UnreadLocator,
  userId: string,
  pages: { anchor?: number; forward?: number } = {},
): Promise<UnreadLocatorWindowPages> {
  if (typeof locator.message_id !== 'string' || locator.message_id.trim() === '') {
    throw new Error(`getUnreadLocatorWindow: invalid message id ${JSON.stringify(locator.message_id)}`)
  }

  const forwardLimit = pages.forward ?? UNREAD_LOCATOR_FORWARD_PAGE
  // 尾部与两页并发取（同一瞬间的库）；取完之后到达的是真的新消息，经 realtime 照常落进未读。
  const [anchorPage, forwardPage, tailSeq] = await Promise.all([
    readLocatorStreamPage(chatId, locator, userId, { direction: 'anchor', limit: pages.anchor ?? UNREAD_LOCATOR_ANCHOR_PAGE }),
    readLocatorStreamPage(chatId, locator, userId, { direction: 'forward', limit: forwardLimit }),
    readStreamTailSeq(chatId, userId),
  ])
  const overlaid = await applyMessageOverlays([...anchorPage.items, ...forwardPage.items], userId)
  return {
    ...(!anchorPage.items.some(row => row.id === locator.message_id) && { anchorHidden: true as const }),
    anchorRows: overlaid.slice(0, anchorPage.items.length),
    forwardRows: overlaid.slice(anchorPage.items.length),
    // limit 与「取没取满」的判定在同一处，两者不会各自漂移成两个独立默认值。
    reachedTail: forwardPage.rowCount < forwardLimit,
    tailSeq,
  }
}
