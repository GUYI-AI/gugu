import { replica } from '../replica'
import { NEXT_CALLS_BATCH, readNextCalls } from './nextCalls'

/**
 * @@@opening-calls — the server's answer for one opening's calls (@@@call-stop-cursor): every call after what the list had
 * read as the opening began, read page by page to a short one. Not the list's first call: a list that had not yet heard
 * of the new messages names none, and the opening still has them. Keyed by the conversation, that read position and the
 * opening's generation, so every reader of one opening shares one read and its answer (a redraw, a press or hiding the
 * pill never asks again), and every later opening asks afresh. Read once the conversation shows messages past that
 * position; a call arriving later lands live (@@@live-calls), except one the opening's first snapshot absorbs: that
 * publication reads this again (@@@opening-calls-refresh). A failed read is retried; until an answer there is no pill.
 * No `keep`, so an answer stays while the account does: its opening's cursor remembers what was taken while the panel is
 * away, and dropped and read again it would name calls that came since and were never stops, counting seen calls again.
 */
export const openingCalls = replica({
  name: 'openingCalls',
  scope: 'account',
  fresh: Number.POSITIVE_INFINITY,
  retry: true,
  retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 30_000),
  // `generation` only names the opening in the key.
  read: async (_owner: string, chatId: string, readThrough: number, _generation: number): Promise<number[]> => {
    const seqs: number[] = []
    for (let after = readThrough; ;) {
      const page = await readNextCalls(chatId, after)
      seqs.push(...page)
      if (page.length < NEXT_CALLS_BATCH) return seqs
      after = page[page.length - 1]!
    }
  },
})
