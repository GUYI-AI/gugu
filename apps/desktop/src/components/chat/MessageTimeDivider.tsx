import type { CSSProperties } from 'react'
import { formatCalendarDay } from '@/i18n/format'
import { useLocale } from '@/i18n/useLocale'
import { Chip } from '../ui/Chip'

const DIVIDER_STYLE: CSSProperties = { textAlign: 'center', margin: 'var(--spacing-sm) 0 var(--spacing-xs)', userSelect: 'none' }

/**
 * The time divider above a message row (the list, the chat preview card).
 * @@@ui-ruler 时间分隔 = Chip(小标签的唯一实现:18px 药丸、caption 字号、muted 底)。原来是这里自己拍的 10px 圆角 + 2/10 内距 + 裸 11px。
 */
export function MessageTimeDivider({ at }: { at: string }) {
  const { resolvedLocale } = useLocale()
  return <div style={DIVIDER_STYLE}><Chip>{formatCalendarDay(at, { withTime: true }, resolvedLocale)}</Chip></div>
}
