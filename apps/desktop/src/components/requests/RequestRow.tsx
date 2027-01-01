import type { KeyboardEvent, ReactNode } from 'react'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { ListRowContent } from '../ui/ListRow'
import { formatCalendarDay } from '@/i18n/format'
import { cn } from '@/lib/cn'

// 「新的请求」里每一条请求(lib/requests/requestItems)的一行与详情底部。
const openOnKey = (open: () => void) => (event: KeyboardEvent<HTMLDivElement>) => {
  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open() }
}

// ── Request row (shared) ──────────────────────────────────────────────────────

// @@@6418 每一条请求是同一种表达:头像 · 谁 · 一行说明 · 行尾。行的几何、头像大小与按钮只此一份,
// 条目只决定「显示什么」和「点了做什么」。点行看详情。
// 第一行:名字 · 申请时间(与小铃铛的行同一种写法,formatCalendarDay),时间和名字在同一条线上;
// 第二行:说明 · 行尾。行尾:等我处理的是两个等宽按钮(次要在左、主要在右,同确认框),其余是灰字状态;右边与时间对齐。
// 头像:手机 36、桌面 32(设计 12-17)。
type RequestPerson = { name: string; avatarUrl?: string | null; seed: string; isAgent: boolean }

export function RequestRow({
  person,
  phone,
  name,
  sub,
  createdAt,
  status,
  onOpen,
  loading,
  onAccept,
  onReject,
  acceptLabel,
  rejectLabel,
  acceptData,
  rejectData,
  rowData,
  selected,
}: {
  /** Who asked; null while their profile is not read yet (a placeholder of the same size). */
  person: RequestPerson | null
  phone: boolean
  name: ReactNode
  sub: ReactNode
  /** When it was asked (created_at). */
  createdAt: string | null
  status: string | null
  onOpen: () => void
  loading: boolean
  onAccept?: () => void
  /** Absent with `rejectLabel` for a request that has one button. */
  onReject?: () => void
  acceptLabel: string
  rejectLabel?: string
  acceptData?: Record<string, string | undefined>
  rejectData?: Record<string, string | undefined>
  rowData?: Record<string, string | undefined>
  /** 它的详情正开着(桌面抽屉)。 */
  selected?: boolean
}) {
  const avatarSize = phone ? 36 : 'sm'
  const avatar = person
    ? <Avatar name={person.name} avatarUrl={person.avatarUrl ?? null} seed={person.seed} size={avatarSize} isAgent={person.isAgent} />
    : <div className={phone ? 'gg-avatar-shape size-9 bg-[var(--card)]' : 'gg-avatar-shape size-[var(--avatar-sm)] bg-[var(--card)]'} />
  const trailing = <RequestActions status={status} loading={loading} onAccept={onAccept} onReject={onReject} acceptLabel={acceptLabel}
    rejectLabel={rejectLabel} acceptData={acceptData} rejectData={rejectData} className="nfp-reqactions grid grid-cols-2 gap-2" buttonClassName="min-w-[76px]" />
  return (
    <div className="nfp-reqrow gg-list-row gg-row" role="button" tabIndex={0} data-selected={selected || undefined} onClick={onOpen} onKeyDown={openOnKey(onOpen)} {...rowData}>
      <ListRowContent leading={avatar} title={<span className="nfp-name">{name}</span>} meta={formatCalendarDay(createdAt)} subtitle={sub} trailing={trailing} />
    </div>
  )
}

// 行尾那一格:等我处理的是两个按钮,办完是灰字。「新的请求」的行与铃铛的行共用(铃铛窄,尺寸由它那一格定)。
export function RequestActions({ status, loading, onAccept, onReject, acceptLabel, rejectLabel, acceptData, rejectData, className, buttonClassName }: {
  status: ReactNode
  loading: boolean
  onAccept?: () => void
  onReject?: () => void
  acceptLabel: string
  rejectLabel?: string
  acceptData?: Record<string, string | undefined>
  rejectData?: Record<string, string | undefined>
  className?: string
  buttonClassName?: string
}) {
  if (status) return <span className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{status}</span>
  return <div className={className} onClick={(event) => event.stopPropagation()}>
    {onReject ? <Button variant="secondary" size="sm" className={buttonClassName} {...rejectData} onClick={onReject} disabled={loading}>{rejectLabel}</Button> : null}
    {/* A lone button keeps the main button's column. */}
    <Button variant="primary" size="sm" className={cn(buttonClassName, !onReject && 'col-start-2')} {...acceptData} onClick={onAccept} disabled={loading || !onAccept}>{acceptLabel}</Button>
  </div>
}

// 详情底部:等我处理的是同一对操作(先收起详情,结果落在那一行上),其余是同一句状态。
// 次序与行上、与全产品的确认框(confirm-action-dialog)一致:次要的在左,主要的在右。
export function DetailFooter({ status, loading, onAccept, onReject, acceptLabel, rejectLabel }: {
  status: string | null
  loading: boolean
  onAccept?: () => void
  onReject?: () => void
  acceptLabel: string
  rejectLabel?: string
}) {
  if (status) return <span data-testid="request-detail-status">{status}</span>
  return (
    <>
      {onReject ? <Button variant="secondary" size="sm" disabled={loading} onClick={onReject}>{rejectLabel}</Button> : null}
      <Button variant="primary" size="sm" disabled={loading || !onAccept} onClick={onAccept}>{acceptLabel}</Button>
    </>
  )
}

