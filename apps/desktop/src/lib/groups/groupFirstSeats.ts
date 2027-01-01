import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { GROUP_MOSAIC_MEMBERS } from '@gugu/core/shared/ui/groupMosaic'
import { replica } from '../replica'
import { subscribeRoomChanges } from '../roomChanges'
import { subscribeTopicLineChanges } from '../topicLineChanges'

/** Reads on their way at once: a screen of groups is a screen of small requests. */
const AT_ONCE = 4
/** A group whose read failed is not asked for again this soon, however often its row comes back on screen. */
const FAILED_FOR_MS = 60_000
/** What is said of many seats in one moment (a busy group, every channel standing again) is one read per group. */
const GATHER_MS = 2_000

let out = 0
const turns: Array<() => void> = []
/** Runs when fewer than AT_ONCE others do. */
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (out < AT_ONCE) out += 1
  else await new Promise<void>(resolve => { turns.push(resolve) })
  try {
    return await run()
  } finally {
    // Its place goes straight to the next one waiting.
    const next = turns.shift()
    if (next) next()
    else out -= 1
  }
}

const failedAt = new Map<string, number>()

/**
 * @@@group-first-seats - who took the first seats of a group, oldest first: what its mosaic draws, and nothing else. Never
 * a roster (@@@roster-cell): it does not say who else sits there. One small read per group shown, since
 * chat.list_rosters answers with every seat, and four per group in one request (the members embedded in their chats)
 * has the row policies judge every seat of every group first: 1.4 s for a group of a thousand.
 */
export const groupFirstSeats = replica({
  name: 'groupFirstSeats',
  scope: 'account',
  fresh: Infinity,
  // Its events come on the group's head channel; standing again after a break is heard below.
  toldBy: 'head',
  // The first screens of the list, drawn in the first frame.
  persist: { maxBytes: 512, maxEntries: 60 },
  networkRead: ({ postgrest, signal }, owner, chatId: string): Promise<string[]> => inTurn(async () => {
    const key = `${owner}:${chatId}`
    signal.throwIfAborted()
    if (Date.now() - (failedAt.get(key) ?? -Infinity) < FAILED_FOR_MS) throw new Error('The first seats of this group could not be read a moment ago')
    // Loaded by the read: every face drawn imports this module, and most of them belong to no group.
    const { chatDb } = await import('../supabase')
    const { data, error }: PostgrestSingleResponse<unknown> = await postgrest(chatDb.rpc('list_member_ids', { p_chat_id: chatId })
      // The order list_rosters puts seats in: who joined in one moment stand by id. It orders only by what it selects.
      .select('user_id,joined_at').order('joined_at').order('user_id').limit(GROUP_MOSAIC_MEMBERS))
    signal.throwIfAborted()
    if (error) { failedAt.set(key, Date.now()); throw new Error(error.message) }
    failedAt.delete(key)
    return (data as { user_id: string }[]).map(seat => seat.user_id)
  }),
})

const moved = new Set<string>()
function readAgain(chatId: string): void {
  if (!groupFirstSeats.entries(chatId).length) return
  if (!moved.size) setTimeout(() => {
    const ids = [...moved]
    moved.clear()
    for (const id of ids) void groupFirstSeats.refresh(id)
  }, GATHER_MS)
  moved.add(chatId)
}

/** The newest roster version heard of each group. */
const heard = new Map<string, number>()
subscribeRoomChanges((_viewer, chatId, kind, v, seats) => {
  if (kind !== 'roster') return
  const before = heard.get(chatId)
  if (before !== undefined && v <= before) return
  heard.set(chatId, v)
  const first = groupFirstSeats.peekValue(chatId)
  // Seats that follow what was heard last say all that moved: one who came stands behind the first ones, if there are enough.
  if (seats && first?.length === GROUP_MOSAIC_MEMBERS && (before === undefined || v === before + 1) && !seats.some(seat => first.includes(seat.user_id))) return
  readAgain(chatId)
})
subscribeTopicLineChanges((_viewer, groupId, change) => { if (change.kind === 'all') readAgain(groupId) })
