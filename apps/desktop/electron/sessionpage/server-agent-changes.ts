import { listAgents } from '@gugu/core'
import { headOf, isGap, PAGE, readIdentityRemoval, readPage, type AccountRevisionOperation } from '@gugu/core/shared/accountLog'
import { compareVersion } from '@gugu/core/shared/chat-list/conversation'
import type { createAccountAuth } from '../foundation/account'
import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import { makeChatClient, supabase } from '../supabase'

/**
 * @@@server-agent-changes - A server has no window whose page reads the account log for it (@@@owned-agents-changed), so
 * it reads the log itself: a number is announced on the topic it already holds, the rows up to it are read, and one that
 * names an agent of this server is acted on as the page's word is on a desktop. Without it an agent archived elsewhere
 * stayed until the device runtime's own look at the cloud, up to two minutes, and a waiting approval could still be given.
 *
 * One read at a time: what is announced meanwhile is one more read after it. A read that fails is not tried again by
 * itself: the next number, the next join or the device runtime's look covers it.
 */
export function createServerAgentChanges({ since, agentsHere, changed, failed }: {
  /** chat.sync_since: the rows after this number. */
  since: (cursor: string) => Promise<unknown>
  agentsHere: () => Promise<ReadonlySet<string>>
  changed: (removed: boolean) => Promise<void>
  failed: (error: unknown) => void
}): (heard?: { payload: unknown }) => Promise<void> {
  /** Read to here; null: not known since the topic was joined. */
  let cursor: string | null = null
  /** The highest number announced since the last read began. That read may have returned its row already. */
  let news: string | null = null
  let reading = false

  /** What the log said is not known: the cloud is asked about every agent here. */
  function look(): Promise<void> {
    cursor = null
    news = null
    return changed(true)
  }

  async function tell(operations: readonly AccountRevisionOperation[]): Promise<void> {
    const named = operations.filter(({ event }) => event === 'agent_changed')
    if (!named.length) return
    const here = await agentsHere()
    const mine = named.filter(({ payload }) => here.has(String((payload as { agent_user_id?: unknown } | null)?.agent_user_id)))
    if (mine.length) await changed(mine.some(({ payload }) => readIdentityRemoval(payload) !== null))
  }

  async function read(from: string): Promise<void> {
    news = null
    let page: ReturnType<typeof readPage>
    try { page = readPage(await since(from), from) } catch (error) {
      if (isGap(error)) return look()
      throw error
    }
    // Joined again meanwhile: every agent here was asked about.
    if (cursor !== from) return
    if (page.hasMore) return look()
    cursor = page.operations.at(-1)?.revision ?? from
    await tell(page.operations)
  }

  return async (heard) => {
    const head = heard ? headOf(heard.payload) : null
    if (head === null) return look().catch(failed)
    // The first number since the topic was joined: the cloud is asked once more, for whatever was said before it.
    if (cursor === null) {
      cursor = head
      return changed(true).catch(failed)
    }
    if (news === null || compareVersion(news, head) < 0) news = head
    if (reading) return
    reading = true
    while (cursor !== null && news !== null && compareVersion(news, cursor) > 0) await read(cursor).catch(failed)
    reading = false
  }
}

export function followServerAgentChanges({ ownerId, getSessionpageAuth, ownedAgentsChanged }: {
  ownerId: string
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  ownedAgentsChanged: (removed: boolean) => Promise<void>
}): Promise<() => Promise<void>> {
  const log = createLogger('server/agent-changes')
  return subscribeDesktopOwnerBroadcast({
    supabase, warn: message => log.warn({}, message), topic: `gugu:user:${ownerId}:events`, event: 'im_revision_advanced', said: 'Account log',
    onChanged: createServerAgentChanges({
      since: async (cursor) => {
        const auth = await getSessionpageAuth()
        if (auth?.userId !== ownerId || !auth.accessToken) throw new Error('This server is not signed in to its account')
        const { data, error } = await makeChatClient(auth.accessToken).rpc('sync_since', { p_after_revision: cursor, p_limit: PAGE })
        if (error) throw error
        return data
      },
      agentsHere: async () => new Set((await listAgents(process.env)).map(agent => agent.gugu_user_id)),
      changed: ownedAgentsChanged,
      failed: error => log.warn({ error: String((error as { message?: unknown } | null)?.message ?? error) }, 'The account log could not be read'),
    }),
  })
}
