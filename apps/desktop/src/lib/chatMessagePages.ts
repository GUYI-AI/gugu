import { messageItemFromRow, type RawMessageRow } from '@gugu/core/cloud/messageItem'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { ingestMessagePage } from './messageIngest'
import { applyMessageOverlays } from './chatMessageRevalidation'

/** Canonical network rows enter the store before a caller can publish them to a view. */
export async function ingestFetchedMessagePage(raw: RawMessageRow[], userId: string, page: {
  /** heldMessageEv read before the query. */
  ev: number; chatId: string; limit: number; beforeSeq?: number; afterSeq?: number; threadRootId?: string
}): Promise<MessageItem[]> {
  let rows = raw.map(row => messageItemFromRow(row, userId)).filter((row): row is MessageItem => row !== null)
  if (page.afterSeq === undefined) rows.reverse()
  // messages_view carries no reactions / deliveries / blocks: every page read from the network gets them here, or its
  // put would drop what the conversation's channel already gave the stored row.
  rows = await applyMessageOverlays(rows, userId)
  await ingestMessagePage(userId, rows, page.ev, page.chatId, page.limit, page.beforeSeq, page.afterSeq, page.threadRootId ?? null, raw.length)
  return rows
}
