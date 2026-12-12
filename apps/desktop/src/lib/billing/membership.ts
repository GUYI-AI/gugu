// 会员面:用户当前在哪一档、到什么时候、加量包怎么换算。
//
// 与 quota.ts 的分工:那边答「本周还能花多少」(额度窗口),这边答「我买的是什么」(档位与订阅)。
// 两者都从服务端取,客户端不推导 —— 档位数值是运营配置,写进界面就等于调价要发版。
//
// 档位名称不入库:后端只给 tier_key(free/plus/pro/max),界面用它查本地化文案。
// 这样改文案不用跑迁移,加语言也不用动数据库。
import type { CreditAmount } from '@gugu/core/billing/creditAmount'
import type { MembershipV2 } from './v2/readers'

export type MembershipTier = 'free' | 'plus' | 'pro' | 'max'

const TIER_KEYS: readonly string[] = ['free', 'plus', 'pro', 'max']

export interface Membership {
  planId: string
  tier: MembershipTier
  /** 该档月价(元)。免费档为 0。 */
  monthlyPriceCny: CreditAmount
  /** 该档一个订阅周期的额度 —— 只有这一个池子,没有窗中窗。 */
  periodCredits: CreditAmount
  /** 周期时长(小时)。与订阅周期同长,所以 30 天里不会出现「第 5 个周」。 */
  periodHours: number
  /** 订阅到期时刻;免费档 / 未订阅为 null。 */
  expiresAt: Date | null
  /** 不过期积分余额(加量包与一次性赠送)。 */
  balanceCredits: CreditAmount
  /** 加量包换算:每人民币元多少积分。 */
  topupCreditsPerCny: CreditAmount
}

/** A future server tier is unreadable by this client, never an inferred free plan. */
type MembershipProjection =
  | { state: 'value'; value: Membership }
  | { state: 'unreadable'; reason: 'unrecognized-tier' }

function toTier(value: unknown): MembershipTier | null {
  return typeof value === 'string' && TIER_KEYS.includes(value) ? value as MembershipTier : null
}

export function membershipProjection(row: MembershipV2): MembershipProjection {
  const tier = toTier(row.tierKey)
  if (tier === null) return { state: 'unreadable', reason: 'unrecognized-tier' }
  return { state: 'value', value: {
    planId: row.planId, tier,
    monthlyPriceCny: row.monthlyPriceCny, periodCredits: row.periodCredits, periodHours: row.periodHours,
    expiresAt: row.expiresAt === null ? null : new Date(row.expiresAt),
    balanceCredits: row.balanceCredits, topupCreditsPerCny: row.topupCreditsPerCny,
  } }
}
