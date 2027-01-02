import { edition } from '@gugu/edition/renderer'
import { useAuth } from '@/store/auth'

const HOME = ['agent_total', 'groups_per_user']

/**
 * The home page draws the agent limit and the groups card, so a person's own account reads both at once. An
 * organization's account reads each by itself (`undefined`: the caller's own keys): the server answers a member who may
 * not see the pool's report only when `agent_total` is asked for alone, and would leave it out of a longer list.
 */
export function useHomeLimitKeys(): readonly string[] | undefined {
  const { user } = useAuth()
  return edition.account.isManaged(user) ? undefined : HOME
}
