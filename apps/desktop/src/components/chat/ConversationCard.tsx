import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, ChevronRight, Info, Pencil } from '@/lib/icons'
import { InlineNameInput } from '../ui/InlineNameInput'
import { DetailsSwitch } from '../details/DetailsParts'
import { menuSurfaceClassName } from '../ui/Menu'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import './group-details-entry-hint.css'

/** One row of the card: the icon, its words, what sits at its end. */
interface ConversationCardRow {
  icon: ReactNode
  label: string
  end?: ReactNode
  testId?: string
  className?: string
  run: () => void
}

/**
 * The conversation's card (第 16 版「名片」): what clicking the conversation's name opens, the same for my agent, a
 * person and a group. Name (click to rename, ❌ a harness mark before it), one line under it, 消息通知, one action of its
 * own kind (an agent restarts, a group or topic searches its history), then 「详情 ›」 into the side panel's 详情 tab.
 * Only draws: every row is the existing action its caller passes in.
 */
export function ConversationCard({ avatar, name, subtitle, onRename, notify, action, onDetails, detailsHint }: {
  avatar: ReactNode
  name: string
  subtitle?: ReactNode
  /** null = this viewer cannot rename it: the name is plain text. */
  onRename: ((next: string) => Promise<void>) | null
  /** null = it has no notification setting here. */
  notify: { on: boolean; set: (on: boolean) => void } | null
  action: ConversationCardRow | null
  onDetails: () => void
  detailsHint?: string
}) {
  const { t } = useTranslation('messaging')
  const [editing, setEditing] = useState(false)
  return (
    <div data-testid="conversation-card" className={`${menuSurfaceClassName} w-[300px] rounded-xl p-[6px] shadow-[var(--card-pop-shadow)]`}>
      <div className="flex items-center gap-3 px-[10px] pt-[10px] pb-3">
        <span className="flex shrink-0">{avatar}</span>
        <div className="min-w-0 flex-1">
          {editing && onRename
            ? <InlineNameInput name={name} onCommit={onRename} onClose={() => setEditing(false)} testId="conversation-card-name-input"
              className="block w-full text-[length:var(--font-title)] leading-[22px] font-semibold" />
            : <ButtonPrimitive data-testid="conversation-card-name" disabled={!onRename} title={onRename ? t('conversationCard.rename') : undefined}
              onClick={() => setEditing(true)}
              className="-ms-1 flex max-w-full min-w-0 items-center gap-[6px] rounded-[var(--radius-document)] px-1 text-left text-[length:var(--font-title)] leading-[22px] font-semibold enabled:cursor-text enabled:hover:bg-row-hover">
              <span className="truncate">{name}</span>
              {onRename ? <Pencil size={13} className="shrink-0 text-[var(--faint-fg)]" /> : null}
            </ButtonPrimitive>}
          {subtitle ? <div className="flex min-w-0 items-center gap-[6px] truncate text-[length:var(--font-caption)] leading-[18px] text-[var(--muted-fg)]">{subtitle}</div> : null}
        </div>
      </div>
      {notify ? <CardRow icon={<Bell size={16} />} label={t('conversationCard.notifications')} testId="conversation-card-notify" className="max-[719px]:min-h-11" run={() => notify.set(!notify.on)}
        end={<DetailsSwitch on={notify.on} onChange={notify.set} label={t('conversationCard.notifications')} />} /> : null}
      {action ? <CardRow {...action} /> : null}
      <div className="mx-[10px] my-1 h-px bg-[var(--border)]" />
      <CardRow icon={<Info size={16} />} label={t('conversationCard.details')} testId="conversation-card-details" run={onDetails}
        className={detailsHint ? 'group-details-entry-row' : undefined}
        end={detailsHint ? <span className="group-details-entry-label">{detailsHint}<ChevronRight size={14} /></span> : <ChevronRight size={14} />} />
    </div>
  )
}

function CardRow({ icon, label, end, testId, run, className = '' }: ConversationCardRow) {
  return (
    <div role="button" tabIndex={0} data-testid={testId} onClick={run}
      onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); run() } }}
      className={`flex h-9 cursor-pointer items-center gap-[10px] rounded-lg px-[10px] text-[length:var(--font-body)] hover:bg-row-hover ${className}`}>
      <span className="flex shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {end ? <span className="ms-auto flex items-center gap-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{end}</span> : null}
    </div>
  )
}
