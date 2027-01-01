import type { CSSProperties } from 'react'
import type { TFunction } from 'i18next'
import { formatNumber } from '@/i18n'

/** 13,300,000,000 → 「133亿」/「13.3B」:数量级比个位数重要,读的人一眼要知道是「亿」还是「万」。 */
export function compact(value: number): string {
  return formatNumber(value, { notation: 'compact', maximumFractionDigits: 1 })
}

function pad(n: number) { return String(n).padStart(2, '0') }
/** 时间列:YYYY-MM-DD HH:mm:ss,本地时区。 */
export function stamp(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function plain(value: number, fractionDigits = 0): string {
  return formatNumber(value, { maximumFractionDigits: fractionDigits })
}

/** Keep small positive cache shares distinct from an actual zero. */
export function cachePercent(rate: number | null): string {
  if (rate === null) return '—'
  const percent = rate * 100
  if (percent > 0 && percent < 0.1) return '<0.1%'
  return `${plain(percent, percent > 0 && percent < 1 ? 1 : 0)}%`
}

/** 秒 → 「45 分钟」「3.2 小时」「60 小时」。不到 10 小时留一位小数,再多就取整。 */
export function duration(seconds: number, t: TFunction<'settings'>): string {
  if (seconds < 3600) {
    const minutes = Math.round(seconds / 60)
    if (seconds > 0 && minutes === 0) return t('usage.minutes', { count: 1, value: '<1' })
    return t('usage.minutes', { count: minutes, value: plain(minutes) })
  }
  const hours = seconds / 3600
  return t('usage.hours', { value: plain(hours, hours < 10 ? 1 : 0) })
}

/**
 * 图表里由数据决定的几何(柱高、条宽、色带占比)只能走 style —— 它们不是布局常量,
 * 写不成类名。集中在这几个工厂里,组件里不散落 inline 几何。
 */
export function heightPx(px: number): CSSProperties {
  return { height: px }
}
export function swatch(color: string): CSSProperties {
  return { background: color }
}
export const HEAT_SCALE = [0, 1, 2, 3, 4].map((level) => `var(--usage-heat-${level})`)

/** Keep a non-empty file visible, even when it is much smaller than the account's limit. */
export function usageBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${plain(value, 1)} ${units[index]}`
}
