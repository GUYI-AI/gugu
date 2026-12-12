// 「用户能用多少」这句话的**唯一**写法。
//
// 以前侧栏、积分面板、设置里的额度页各拼各的:同样两个数(余额、窗口余量)拼出三种说法,
// 其中还有一种是不成立的 —— 余额 30 而窗口还剩 200 时报「还剩 200 积分」。
// 现在句子只有这一处,数只来自 core 的 deriveSpendingPower(它取两道闸里小的那个)。
import { creditUnits, type CreditAmount } from '@gugu/core/billing/creditAmount'
import { formatCreditDecimal } from './v2/decimal'
import { formatNumber, getLocaleSnapshot, type SupportedLocale } from '@/i18n'

type SpendingPowerLocale = SupportedLocale

/** 低于这个数就没法用两位小数如实写出来。 */
const SMALLEST_SHOWN_CREDITS = 0.01

/**
 * 积分显示到**小数点后两位**(owner 2026-08-17 定)。
 *
 * 单笔调用可能在 0.0x 量级 —— 只显示整数的话,整张用量流水会清一色是同一个占位符,等于什么都没说。
 *
 * 尾随的 0 不补:余额 1200 就写 1,200,不写 1,200.00。「支持两位小数」是**能写得下**,
 * 不是每个数都要拖两位。
 *
 * ❌ 真实扣费永远不许显示成 0。两位小数写不下的正数走 `<0.01` —— 这条是从上一版
 * (整数 + `<1`)继承来的,当时就已经踩过:把一笔真花掉的钱印成 0,用户对不上账。
 */
export function formatCredits(
  credits: CreditAmount,
  locale: SpendingPowerLocale = getLocaleSnapshot().resolvedLocale,
): string {
  if (typeof credits === 'string') return formatCreditDecimal(credits, locale)
  if (credits > 0 && credits < SMALLEST_SHOWN_CREDITS) {
    return `<${formatNumber(SMALLEST_SHOWN_CREDITS, {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    }, locale)}`
  }
  return formatNumber(credits, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }, locale)
}

/**
 * 英文单复数(credit / credits)按**写出来的那个数**取:0.999 显示成「1」,拿原值去选就成了「1 credits」。
 * `<0.01` 那一档四舍五入成 0,照样选复数。
 */
export function creditCount(credits: CreditAmount): number {
  // This is a plural selector, not an amount conversion. English only needs abs(displayed)==1.
  if (typeof credits === 'string') {
    const value = creditUnits(credits), magnitude = value < 0n ? -value : value
    return (magnitude + 500_000n) / 1_000_000n === 100n ? 1 : 0
  }
  return Math.round(credits * 100) / 100
}

/** 流水与余额同一把尺:同一个数在两处不该长得不一样。 */
export function formatUsageCredits(
  credits: CreditAmount,
  locale: SpendingPowerLocale = getLocaleSnapshot().resolvedLocale,
): string {
  return formatCredits(credits, locale)
}
