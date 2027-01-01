import { z } from 'zod'
import { link } from '../connection/link'
import { replica } from '../replica'
import { subscribeRoomChanges } from '../roomChanges'
import { chatDb } from '../supabase'

export type ResourceScope = 'all' | 'personal' | 'shared'

const amount = z.number().int().nonnegative()
const timestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)))
const item = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  unit: z.enum(['count', 'bytes']),
  used: amount,
  reserved: amount,
  limit: amount.nullable(),
  shared: z.boolean(),
  observe_only: z.boolean(),
  overage: amount,
  resets_at: timestamp.nullable(),
  warning: z.boolean(),
  message: z.string().nullable(),
  action: z.string().nullish(),
})
const usage = z.object({
  group_id: z.string().nullable(),
  can_manage: z.boolean().nullish(),
  evaluated_at: timestamp,
  expires_at: timestamp.nullable(),
  plan_label: z.string().nullish(),
  group_limits: z.object({
    group_members: amount.nullish(), group_bots: amount.nullish(),
  }).nullish(),
  upgrade: z.object({
    label: z.string().nullish(), cloud_computers: amount.nullish(),
    // The plan that gives more groups can be higher than the one that gives a cloud computer.
    groups_label: z.string().nullish(), groups_per_user: amount.nullish(),
  }).nullish(),
  items: item.array(),
})

export type ResourceItem = z.infer<typeof item>
export type ResourceUsageData = z.infer<typeof usage>
type Request = [groupId: string | null, scope: ResourceScope, claim: boolean, keys?: readonly string[]]

async function readUsage(_owner: string, groupId: string | null, scope: ResourceScope, claim: boolean, keys?: readonly string[]): Promise<ResourceUsageData> {
  const { data, error } = await chatDb.rpc('resource_usage', {
    p_group: groupId, p_scope: scope, p_claim: claim && document.visibilityState !== 'hidden', p_keys: keys ?? null,
  })
  if (error) throw new Error(error.message)
  const result = usage.parse(data)
  if (result.group_id !== groupId || (scope === 'all' && (groupId !== null || !keys?.length) && !result.items.length)
    || result.items.some((row) => scope !== 'all' && row.shared !== (scope === 'shared'))) {
    throw new Error('Unexpected resource usage scope')
  }
  return result
}

// A change on another device may have no event. While shown, reread at the
// next reset or expiry (server time), and at least once a minute.
function nextRead(value: ResourceUsageData | undefined, error: Error | null): number {
  let delay = 60_000
  if (!value || error) return delay
  const now = Date.parse(value.evaluated_at)
  for (const end of [value.expires_at, ...value.items.map((row) => row.resets_at)]) {
    if (end && Date.parse(end) > now) delay = Math.min(delay, Date.parse(end) - now)
  }
  return delay
}

function watchUsage(owner: string, groupId: string | null) {
  const refresh = () => { void resourceUsage.refresh(groupId) }
  const stop = link.onReturn(refresh)
  const stopRoom = groupId && subscribeRoomChanges((viewer, id, kind) => {
    if (viewer === owner && id === groupId && (kind === 'roster' || kind === 'settings')) refresh()
  })
  return () => { stop(); if (stopRoom) stopRoom() }
}

// The server atomically claims a warning for the visible scope. Do not replay
// the previous visit's warning or cancel a claim for a concurrent refresh.
export const resourceUsage = replica<Request, ResourceUsageData>({
  name: 'resourceUsage',
  scope: 'account',
  read: readUsage,
  keep: 0,
  refreshJoinsRead: true,
  refreshEvery: nextRead,
  watch: { group: (groupId) => groupId, start: watchUsage },
})
