import type { FriendRequest } from '@gugu/core/shared/types/contacts'

export type FriendRequestEntry = { request: FriendRequest; direction: 'received' | 'sent' }

/** 等我处理 = 收到的、还待处理的;页头的待处理数只数它。 */
export const awaitsMe = ({ request, direction }: FriendRequestEntry) => direction === 'received' && request.status === 'pending'

/**
 * 「新的请求」只有一个顺序:按申请时间,新的在前;等我处理的不提前(owner msg:c0fe0890:不同类别按时间混排,像小铃铛、像微信)。
 * 好友申请、群邀请、入群申请共用这一条。
 */
export const newestFirst = (a: { created_at: string | null }, b: { created_at: string | null }) => (b.created_at ?? '').localeCompare(a.created_at ?? '')

/**
 * 好友 / Agent 列表:收到的与我发出的混排成一张。
 * 同一对人、同一方向只留最新一条 —— 被拒后重新申请是新的一行,旧的那条不再单独列出。
 */
export function friendRequestEntries(received: readonly FriendRequest[], sent: readonly FriendRequest[]): FriendRequestEntry[] {
  const latest = new Map<string, FriendRequestEntry>()
  for (const [direction, rows] of [['received', received], ['sent', sent]] as const) {
    for (const request of rows) {
      const key = `${direction}:${request.sender_id}:${request.receiver_id}`
      const kept = latest.get(key)
      if (!kept || kept.request.created_at < request.created_at) latest.set(key, { request, direction })
    }
  }
  return [...latest.values()].sort((a, b) => newestFirst(a.request, b.request))
}

/** 行尾的灰字状态;收到·待处理没有状态(那一行是同意 / 忽略按钮)。 */
export function friendRequestStatusKey({ request, direction }: FriendRequestEntry): string | null {
  if (request.status === 'accepted') return 'friendRequests.statusAdded'
  if (direction === 'received') return request.status === 'rejected' ? 'friendRequests.statusIgnored' : null
  return request.status === 'pending' ? 'friendRequests.waiting' : 'friendRequests.statusDeclined'
}
