import { remoteFailureKind } from '@gugu/session-core/session-record/contract'

/**
 * 「这次读失败了,要不要自己再试一次?」—— 读时间线**唯一**的重试判据。它不等任何记录:新会话的记录还没写出来时,
 * 宿主先给替身、记录写出来时经订阅推过来(宿主 `record-arrival.ts`,@@@record-arrival)。
 *
 * owner 2026-09-08:「如果是要加载消息,正常加载就好了,不应该是先报一个红色的报错、
 * 等我刷新之后才显示出来,这个问题蛮严重的。」他撞见的正是这条路以前的行为:**任何**一次失败都当场画红框 +
 * 一个「重新读取」按钮 —— 而那些失败里最常见的一类(广播频道刚开、机器一时没应答)按一下按钮就好了。
 * 把这一下按钮留给人,等于把一件机械活派给用户。
 *
 * 两类分开:
 *   ① **会自己好的**:传输层失败(超时、频道没连上 ⇒ 没有业务错误码,`code` 为 null)、
 *      记录一时读不动(正在被写)。退避重试有限几次,期间界面停在**普通加载态**。
 *   ② **不会自己好的**:这台机器上没这条会话、这种记录不支持、载荷不合法 ——
 *      立刻报红。重试它只是把同一句错话说四遍。
 *
 * ⚠️ 重试次数有限:无限重试会把「打不开」变成一个永远转圈的界面,那比红框更糟 ——
 * 人不知道该等还是该走。退避走完仍失败,就如实报出原文。
 *
 * @param attempt 这是第几次失败(第一次失败传 1)。
 * @returns 下次重试等多久;null = 别重试了,按错误处理。
 */
const TRANSIENT_READ_CODES = new Set(['record_unreadable', 'timeline_failed', 'empty_reply', 'timeout'])
export const LOAD_RETRY_DELAYS_MS = [600, 1_500, 3_000]
/** After those: how often a page that shows a copy asks to be subscribed again, for as long as it is looked at. */
export const LOST_RETRY_MS = 10_000

/**
 * The host ended the subscription for good: the record never came or watching for it failed, the session is gone from that
 * machine, or it may no longer be read. The page's error, ❌ subscribed again.
 */
export const ENDED_FOR_GOOD: ReadonlySet<string | null> = new Set(['record_not_found', 'record_watch_failed', 'session_not_found', 'SESSION_NOT_FOUND', 'not_granted', 'revoked'])
/** What only a person puts right: a disk to connect, a sign-in, an app to update. */
const NEEDS_A_PERSON: ReadonlySet<string | null> = new Set(['journal_unreachable', 'ssh_sign_in_required', 'ssh_host_key_changed', 'server_outdated'])

/** The machine is away and may be back by itself. A code not known counts as this: asking once too often costs less than a page that stays still. */
export const comesBack = (code: string | null): boolean => !ENDED_FOR_GOOD.has(code) && !NEEDS_A_PERSON.has(code)

/**
 * How a phone says that it cannot be asked now: its last report to the cloud failed, it does not reach the cloud to check
 * who reads, or its host gave its own page no answer.
 */
const PHONE_AWAY: ReadonlySet<string | null> = new Set(['host_not_ready', 'cloud_transport_uncertain', 'host_call_timeout'])
/** Nobody answers there, ❌ a machine that answers and cannot read this one record: that one can still be written to. */
export const unanswered = (code: string | null): boolean => PHONE_AWAY.has(code) || remoteFailureKind(code) === 'machine-unreachable'

export function readRetryDelay(input: {
  code: string | null
  attempt: number
}): number | null {
  // code 为 null = 没有业务错误码 = 这次失败发生在传输层(超时/频道没开起来),那一类会自己好。
  const transient = input.code === null || TRANSIENT_READ_CODES.has(input.code)
  if (!transient) return null
  return LOAD_RETRY_DELAYS_MS[input.attempt - 1] ?? null
}
