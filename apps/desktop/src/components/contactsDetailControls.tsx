import type { ReactNode } from 'react'
import { Button } from './ui/Button'

// 详情页的主按钮与「标签：值」行。

export function ActionButton({
  label,
  onClick,
  testId
}: {
  label: string
  onClick?: () => void
  testId?: string
}) {
  return (
    <Button
      variant="primary"
      size="lg"
      className="leading-[var(--lh-body)]"
      data-testid={testId}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}

/**
 * 键值表:整张表一个 grid —— 标签列按最长的那个标签取宽,值列可换行。❌ 写死标签宽度:英文标签会折行,
 * 放不下的单词(Availability)还会压进值里。不是 FieldRow 的子元素(二维码分享等)占满两列。
 */
export function FieldList({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={`grid grid-cols-[max-content_minmax(0,1fr)] [&>:not([data-field-cell])]:col-span-2 ${className ?? ''}`}>{children}</div>
}

const fieldCellClass = 'flex min-h-[var(--control-h-lg)] items-center border-b border-[var(--border-color)] text-[length:var(--font-body)] leading-[var(--lh-body)]'

/** FieldList 里的一行:标签、值两格(两格各画一段底线,中间不留列间距,线是连着的)。 */
export function FieldRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <>
      <div data-field-cell className={`${fieldCellClass} whitespace-nowrap pr-2.5 text-[var(--text-secondary)]`}>{label}</div>
      <div data-field-cell className={`${fieldCellClass} min-w-0 text-[var(--fg)] [overflow-wrap:anywhere]`}>{value}</div>
    </>
  )
}
