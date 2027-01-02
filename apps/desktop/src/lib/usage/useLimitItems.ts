import { useContext } from 'react'
import { useReplica } from '../replica'
import { SurfaceShownContext } from '../retainedSurface'
import { resourceUsage, type ResourceItem } from './resources'

/** An unread, stale-on-error, unlimited or observation-only value cannot disable an action. */
export function atCapacity(item: ResourceItem | undefined): boolean {
  return !!item && !item.observe_only && item.limit !== null && item.used + item.reserved >= item.limit
}

/** Claim only warnings that this visible surface can actually show. All readers share the account replica. */
export function useLimitUsage(keys: readonly string[] | null, groupId: string | null = null, claim = true) {
  const shown = useContext(SurfaceShownContext)
  const read = useReplica(resourceUsage, shown && keys ? [groupId, 'all', claim, keys] : null)
  return read.state === 'value' && !read.error ? read.value : undefined
}

export function useLimitItems(keys: readonly string[] | null, groupId: string | null = null, claim = true) {
  return useLimitUsage(keys, groupId, claim)?.items
}

const AGENT = ['agent_total']
/** `keys`: a surface that draws other meters too asks for them with this one (`useHomeLimitKeys`). */
export function useAgentLimit(enabled: boolean, claim: boolean, keys: readonly string[] = AGENT) {
  const usage = useLimitUsage(enabled ? keys : null, null, claim)
  const item = usage?.items.find(row => row.key === 'agent_total')
  return { item, full: atCapacity(item), evaluatedAt: usage?.evaluated_at }
}

const FRIENDS = ['friends']
export function useFriendLimit(enabled: boolean, claim: boolean) {
  return useLimitItems(enabled ? FRIENDS : null, null, claim)?.find(row => row.key === 'friends')
}

const GROUP = ['group_members', 'group_bots']
export function useGroupLimits(groupId: string | null, claim: boolean, keys: readonly string[] = GROUP) {
  const usage = useLimitUsage(groupId ? keys : null, groupId, claim)
  const find = (key: string) => usage?.items.find(row => row.key === key)
  return { usage, members: find('group_members'), bots: find('group_bots') }
}
