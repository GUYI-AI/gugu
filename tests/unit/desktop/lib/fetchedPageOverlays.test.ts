// @vitest-environment node
// A history page read from messages_view (main timeline or a thread) carries its overlays: the row it puts into the
// store must not drop the reactions the conversation's channel already gave it.
import { beforeEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'

const overlays = vi.hoisted(() => ({ apply: vi.fn(async (rows: MessageItem[]) => rows.map(row => ({ ...row, reactions: [{ emoji: '👍', count: 1, my_reaction: false }] }))) }))
const ingest = vi.hoisted(() => ({ page: vi.fn(async (_user: string, rows: MessageItem[]) => rows) }))
vi.mock('../../../../apps/desktop/src/lib/chatMessageRevalidation', () => ({ applyMessageOverlays: overlays.apply }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessagePage: ingest.page }))
vi.mock('@gugu/core/cloud/messageItem', () => ({ messageItemFromRow: (row: { id: string; seq: number }) => ({ id: row.id, chat_id: 'c-1', seq: row.seq }) }))

const { ingestFetchedMessagePage } = await import('../../../../apps/desktop/src/lib/chatMessagePages')

beforeEach(() => { overlays.apply.mockClear(); ingest.page.mockClear() })

it.each([undefined, 'root-1'])('a page (thread %s) is stored and shown with its reactions', async (threadRootId) => {
  const rows = await ingestFetchedMessagePage([{ id: 'm2', seq: 2 }, { id: 'm1', seq: 1 }] as never, 'me', { ev: 7, chatId: 'c-1', limit: 30, beforeSeq: 3, threadRootId })
  expect(overlays.apply).toHaveBeenCalledTimes(1)
  expect(rows.map(row => [row.id, row.reactions?.[0]?.emoji])).toEqual([['m1', '👍'], ['m2', '👍']])
  const [, stored, ev] = ingest.page.mock.calls[0] as unknown as [string, MessageItem[], number]
  expect(stored[0]?.reactions).toHaveLength(1)
  expect(ev).toBe(7)
})
