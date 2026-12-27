import { parseGuguQrPayload, parseGuguShareLink, type GuguQrPayload } from '@gugu/core/shared/qrPayload'

// @@@scan-route (#537-A) - a camera scan is just another way to produce the string a user would
// @@@1169 (b) - a group_invite QR resolves to a direct token-gated JOIN intent (publicId + joinToken),
// NOT a 数字群号 search. The bare-群号 enumeration search is retired (#653); the scanned/pasted invite
// carries the unguessable token and goes straight to the join-confirm (a /join/:inviteCode route).
export type QrScanRoute =
  // @@@add-friend-unify 扫码一个人的联系人 QR = 加人意图 → add_friend 搜索面（不是「新的请求」收件箱）。
  | { nav: 'add_friend'; query: string }
  | { nav: 'group_join'; publicId: number; joinToken?: string }
  | { nav: 'new_requests' }

export function resolveQrScanRoute(raw: string): QrScanRoute | null {
  return routeOf(parseGuguQrPayload(raw))
}

/** A share link clicked in a message or handed to the App: the scan's route, for this app's own links only. */
export function resolveShareLinkRoute(href: string): QrScanRoute | null {
  return routeOf(parseGuguShareLink(href))
}

function routeOf(payload: GuguQrPayload | null): QrScanRoute | null {
  if (!payload) return null
  if (payload.kind === 'contact') return { nav: 'add_friend', query: String(payload.gugu_number) }
  if (payload.kind === 'group_invite') return { nav: 'group_join', publicId: payload.group_public_id, joinToken: payload.join_token }
  return null
}
