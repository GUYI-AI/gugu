import { subscribeMessageGone } from '../messageGone'
import { replica } from '../replica'
import { streamVisibilityFilter } from './visibleStream'

const PAGE = 250
const OVERFLOW = 1000

type Sends = { singles: number; albums: string[] }

/** Count a send just once even if its files straddle a page or the live boundary. */
export function countSends(live: (string | null)[], snapshot?: Sends): number {
  const albums = new Set(snapshot?.albums)
  let singles = snapshot?.singles ?? 0
  for (const id of live) {
    if (id === null) singles++
    else albums.add(id)
  }
  return singles + albums.size
}

// @@@ordinary-unread - my_list gives the first unread, not a total. The sequence includes private and deleted
// messages. Only mounted desktop badges read the visible range, without message bodies, up to the overflow mark.
export const ordinaryUnread = replica({
  name: 'ordinaryUnread',
  scope: 'account',
  fresh: Infinity,
  keep: 60_000,
  retry: 2,
  networkRead: async (net, owner: string, chatId: string, first: number, through: number): Promise<Sends> => {
    let singles = 0, after = first - 1
    const albums = new Set<string>()
    while (after < through && singles + albums.size < OVERFLOW) {
      const { data, error } = await net.postgrest(streamVisibilityFilter(chatId, owner, 'seq,send_group_id')
        .neq('sender_user_id', owner).gt('seq', after).lte('seq', through).order('seq').limit(PAGE))
      if (error) throw error
      if (!Array.isArray(data)) throw new Error('Missing unread message page')
      for (const { seq, send_group_id: send } of data as unknown as { seq: number; send_group_id: string | null }[]) {
        if (!Number.isSafeInteger(seq) || seq <= after || seq > through || (send !== null && typeof send !== 'string')) {
          throw new Error('Malformed unread message page')
        }
        after = seq
        if (send === null) singles++
        else albums.add(send)
      }
      if (data.length < PAGE) break
    }
    return { singles, albums: [...albums] }
  },
})

subscribeMessageGone(chatId => { void ordinaryUnread.refresh(chatId) })
