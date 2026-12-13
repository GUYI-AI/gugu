import { replica } from '../replica'
import { NEXT_CALLS_BATCH, readNextCalls } from './nextCalls'

/**
 * @@@opening-calls — the server's answer for one opening's calls (@@@call-stop-cursor): every call from the opening's first
 * on, read page by page to a short one. Keyed by the conversation, the first call and the tail it opened at, so every
 * reader of one opening shares one read and its answer (a redraw, a press or hiding the pill never asks again), and a
 * later opening with newer messages asks afresh. A failed read is retried; until an answer there is no pill.
 */
export const openingCalls = replica({
  name: 'openingCalls',
  scope: 'account',
  fresh: Number.POSITIVE_INFINITY,
  keep: 60_000,
  retry: true,
  retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 30_000),
  // `tail` only names the opening in the key: calls after it are read too, and those landing later come live.
  read: async (_owner: string, chatId: string, first: number, _tail: number): Promise<number[]> => {
    const seqs: number[] = []
    for (let after = first - 1; ;) {
      const page = await readNextCalls(chatId, after)
      seqs.push(...page)
      if (page.length < NEXT_CALLS_BATCH) return seqs
      after = page[page.length - 1]!
    }
  },
})
