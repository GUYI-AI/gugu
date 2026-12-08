import { Fragment, useRef, type ComponentProps, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { ChevronLeft, MessageSquare, X } from '@/lib/icons'
import { useMobileShell } from '../../hooks/useMobileShell'
import { Avatar, type AvatarProps } from '../Avatar'
import { SelectionCheckbox } from '../contacts/ContactSearch'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { ListRow } from '../ui/ListRow'
import { SearchField } from '../ui/SearchField'
import { Sheet } from '../ui/Sheet'
import { SectionLabel } from '../ui/SectionLabel'

/** One chat or person to pick, drawn as the chat list draws it: `avatar` goes to `Avatar` as it is; a topic has none and draws the topic mark. */
export interface ChatPickRow {
  id: string
  name: ReactNode
  avatar?: AvatarProps
  /** After the name: a mark such as 「项目」, or an agent's harness and status. */
  badge?: ReactNode
  /** On the right: such as 「6 人」, or where and when. */
  trailing?: ReactNode
  /** A second line under the name: why a search found it, or the group a lone topic belongs to. */
  hint?: ReactNode
  /** The topics grown out of this chat: drawn under it on the chat list's rail, picked as rows of their own. */
  topics?: readonly ChatPickRow[]
  /** How many more topics it has than are drawn: a 「更多话题」 row under them, as on the chat list (`onMoreTopics`). */
  moreTopics?: number
}

/** A run of rows under a heading (「我的任务」 below the chats): searched and picked as the rows above it are. */
export interface ChatPickSection {
  id: string
  title: ReactNode
  rows: readonly ChatPickRow[]
}

interface ChatPickPanelProps {
  title: string
  onClose: () => void
  /** Names the confirm button `${testId}-action`. */
  testId: string
  rows: readonly ChatPickRow[]
  sections?: readonly ChatPickSection[]
  selected: ReadonlySet<string>
  onToggle: (id: string) => void
  query: string
  onQuery: (query: string) => void
  placeholder: string
  /** Said where no row is left. */
  empty: string
  /** Above the search field (forwarding: what is forwarded). */
  above?: ReactNode
  /** Above the rows while nothing is searched. */
  top?: ReactNode
  /** Under the rows (an App's Hand to: what goes, in the composer's editor); with `listHidden` the rows give it their room. */
  below?: ReactNode
  listHidden?: boolean
  /** The foot: how many are picked (several at once; a one-row pick says nothing), and what the pick is for. */
  picked?: string
  actionLabel: string
  onAction: () => void
  actionDisabled?: boolean
  error?: string | null
  /** A quiet line where an error would stand (what the last action did). */
  notice?: string | null
  /** One chat per pick: a tap picks it (`onToggle`), rows carry no tick and no foot. Default: several, ticked. */
  single?: boolean
  /** In the title bar, before the close button (forwarding: the 「多选」 switch). */
  headerAction?: ReactNode
  /** A row's 「更多话题」 pressed: draw all of its topics. */
  onMoreTopics?: (id: string) => void
  /** The title's 「‹」: back to the step before (a new group's name). On the phone it stands where the close button would. */
  onBack?: () => void
  /** What the search field also carries (keyboard moves through the rows, its combobox role). */
  searchProps?: Partial<ComponentProps<typeof SearchField>>
  /** The picked, as chips; by default the picked rows seen so far. */
  chips?: readonly ChatPickRow[]
  /** Where the rows come from (an address book's devices): a column beside the rows, a strip above them on the phone. */
  sources?: ReactNode
  /** Draws the rows region itself (a long, windowed list); by default `rows` and `sections` in one listbox. */
  list?: ReactNode
  /** Drawn instead of search, rows and foot (nobody to pick yet: what to do instead). */
  blank?: ReactNode
  /** Beside the confirm button (a new group's 「跳过」). */
  besideAction?: ReactNode
  /** Other actions than the pick (an invite link): at the foot's start; under the title on the phone. */
  actions?: ReactNode
}

// The topic sub-row of the chat list (TopicSubRow): indented onto the `.gg-topic-subrows` rail, the topic mark for an avatar.
const TOPIC_ROW_STYLE: CSSProperties = { paddingLeft: 40 }
// The chat list's 「更多话题」 row (TopicSubRows), on the same rail.
const MORE_TOPICS_STYLE: CSSProperties = { width: '100%', justifyContent: 'flex-start', paddingLeft: 40, color: 'var(--text-secondary)' }
const TOPIC_MARK = <MessageSquare size={13} className="shrink-0 self-center" style={{ color: 'var(--faint-fg)' }} />

/** One pickable row: a tick (unless one tap picks), the avatar (or the topic mark), the name and what goes with it. */
export function ChatPickOption({ row, checked, single = false, mobile, ...rest }: {
  row: ChatPickRow
  checked: boolean
  single?: boolean
  mobile: boolean
} & Omit<HTMLAttributes<HTMLDivElement>, 'title'> & { selected?: boolean; [data: `data-${string}`]: string | number | boolean | undefined }) {
  return (
    <ListRow
      data-pick-row={row.id}
      role="option"
      aria-selected={checked}
      mobile={mobile}
      leading={<>{!single && <SelectionCheckbox checked={checked} />}{row.avatar ? <Avatar size={mobile ? 'md' : 'sm'} {...row.avatar} /> : TOPIC_MARK}</>}
      title={row.name}
      accessory={row.badge}
      meta={row.trailing}
      subtitle={row.hint}
      {...rest}
    />
  )
}

/**
 * The one picker: a title, what is picked as chips, a search, the rows, and the foot with what the pick is for. Forwarding,
 * places, dispatch, topic invites, sharing an agent, a webhook's targets and the address-book picker (MemberPicker) all draw
 * it; callers supply the rows, what is picked and the action. A caller that already holds a sheet draws it inside.
 */
export function ChatPickPanel(props: ChatPickPanelProps) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const { rows, sections = [], selected, query, single = false } = props
  // A chip outlives the search that hid its row.
  const seen = useRef(new Map<string, ChatPickRow>()).current
  const renderRow = (row: ChatPickRow, topic = false): ReactNode => {
    seen.set(row.id, row)
    return (
      <Fragment key={row.id}>
        <ChatPickOption row={row} checked={selected.has(row.id)} single={single} mobile={mobile}
          style={topic ? TOPIC_ROW_STYLE : undefined} onClick={() => props.onToggle(row.id)} />
        {row.topics?.length || row.moreTopics ? <div className="gg-topic-subrows">
          {row.topics?.map((one) => renderRow(one, true))}
          {row.moreTopics ? <Button variant="ghost" size="sm" data-pick-more-topics={row.id} aria-expanded={false} style={MORE_TOPICS_STYLE}
            onClick={() => props.onMoreTopics?.(row.id)}>{t('chatList.moreTopics', { count: row.moreTopics })}</Button> : null}
        </div> : null}
      </Fragment>
    )
  }
  const list = props.list ? null : [
    ...rows.map(row => renderRow(row)),
    ...sections.filter(section => section.rows.length > 0).map(section => (
      <div key={section.id} data-pick-section={section.id}>
        <SectionLabel>{section.title}</SectionLabel>
        {section.rows.map(row => renderRow(row))}
      </div>
    )),
  ]
  const chips = single ? [] : props.chips ?? [...selected].flatMap((id) => seen.get(id) ?? [])
  const inset = mobile ? '!px-3' : '!px-5'
  const line = (text: string | null | undefined, alert: boolean) => text
    ? <p role={alert ? 'alert' : 'status'} className={cn('!m-0 !py-2 text-[length:var(--font-caption)]', inset, alert ? 'text-[var(--danger-fg)]' : 'text-[var(--text-secondary)]')}>{text}</p>
    : null
  const listbox = props.list ?? (
    <div role="listbox" aria-multiselectable={!single} hidden={props.listHidden} className="min-h-0 flex-1 overflow-y-auto !px-2 !pb-3">
      {!query.trim() && props.top}
      {list!.length === 0
        ? <p className="!m-0 !p-8 text-center text-[length:var(--font-body)] text-[var(--muted-fg)]">{props.empty}</p>
        : list}
    </div>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PickHeader {...props} mobile={mobile} />
      {props.blank ? <div className="flex min-h-0 flex-1 items-center justify-center !p-6">{props.blank}</div> : <>
        {mobile && props.actions ? <div className="flex shrink-0 !px-3 !pb-2">{props.actions}</div> : null}
        <div className={cn('flex flex-col gap-2 !pb-2', inset)}>
          {props.above}
          <SearchField value={query} onChange={(event) => props.onQuery(event.target.value)} placeholder={props.placeholder} autoFocus={!mobile}
            clearLabel={t('chatList.clearSearch')} onClear={() => props.onQuery('')} {...props.searchProps} />
        </div>
        {chips.length > 0 ? <PickChips chips={chips} inset={inset} onToggle={props.onToggle} /> : null}
        {mobile ? props.sources : null}
        <div className={cn('flex min-h-0 flex-1', !(mobile && props.sources) && 'border-t border-[var(--border-subtle)]')}>
          {mobile ? null : props.sources}
          <div className="relative flex min-w-0 flex-1 flex-col">{listbox}</div>
        </div>
        {props.below}
        {line(props.error, true) ?? line(props.notice, false)}
        {single ? null : <PickFoot {...props} mobile={mobile} />}
      </>}
    </div>
  )
}

type PartProps = ChatPickPanelProps & { mobile: boolean }

/** Back (when there is one), the title, the caller's header action, and close; on the phone the title is centred. */
function PickHeader(props: PartProps) {
  const { t } = useTranslation('messaging')
  const { mobile } = props
  const close = <IconButton aria-label={t('common.close')} onClick={props.onClose}><X size={18} /></IconButton>
  const back = props.onBack ? <IconButton aria-label={t('common.back')} onClick={props.onBack} data-testid={`${props.testId}-back`}><ChevronLeft size={18} /></IconButton> : null
  return (
    <div className={cn('flex items-center gap-2', mobile ? '!px-3 !pt-3 !pb-2' : '!px-5 !pt-4 !pb-3')}>
      {back ?? (mobile ? close : null)}
      <h3 className={cn('m-0 min-w-0 flex-1 truncate text-[length:var(--font-heading)] font-semibold text-[var(--fg)]', mobile && 'text-center')}>{props.title}</h3>
      {props.headerAction}
      {!mobile || back ? close : props.headerAction ? null : <span aria-hidden className="w-[var(--control-h-touch)] shrink-0" />}
    </div>
  )
}

/** What is picked, one capsule each, read out as 「移除 X」; tapping one unpicks it. */
function PickChips({ chips, inset, onToggle }: { chips: readonly ChatPickRow[]; inset: string; onToggle: (id: string) => void }) {
  const { t } = useTranslation('contacts')
  return (
    <div className={cn('flex shrink-0 gap-2 overflow-x-auto !pb-2', inset)}>
      {chips.map((row) => (
        <Button key={row.id} variant="secondary" size="sm" onClick={() => onToggle(row.id)} className="shrink-0 gap-2 !rounded-[var(--radius-capsule)] !pl-1"
          aria-label={typeof row.name === 'string' ? t('createGroup.removeMember', { name: row.name }) : undefined}>
          {row.avatar ? <Avatar {...row.avatar} size="xs" /> : TOPIC_MARK}
          <span className="max-w-[160px] truncate">{row.name}</span><X size={12} />
        </Button>
      ))}
    </div>
  )
}

/** The action: a full-width bar at the foot on the phone; on the desktop, what is picked (or the caller's actions) beside it. */
function PickFoot(props: PartProps) {
  const { mobile } = props
  const action = (
    <Button variant="primary" size={mobile ? 'lg' : 'md'} onClick={props.onAction} disabled={props.actionDisabled ?? false} data-testid={`${props.testId}-action`}
      className={mobile ? 'flex-1' : undefined}>
      {props.actionLabel}
    </Button>
  )
  if (mobile) return <div className="flex shrink-0 gap-2 border-t border-[var(--border-subtle)] !px-3 !py-2">{props.besideAction}{action}</div>
  return (
    <div className="flex shrink-0 items-center justify-end gap-3 border-t border-[var(--border-subtle)] !px-5 !py-3">
      {props.actions ? <div className="me-auto min-w-0">{props.actions}</div>
        : <span className="min-w-0 flex-1 truncate text-[length:var(--font-caption)] text-[var(--muted-fg)]">{props.picked}</span>}
      <div className="flex items-center gap-2" data-picker-confirm-actions="">{props.besideAction}{action}</div>
    </div>
  )
}

/** The picker in a sheet of its own: 480×640 on the desktop, the whole screen on the phone. */
export function ChatPickSheet({ zIndex, open, onClosed, ...props }: ChatPickPanelProps & {
  /** Stacking order, as Sheet's: only a sheet mounted outside the surface it serves names its layer. */
  zIndex?: number | string
  /** As Sheet's: a host that keeps the sheet mounted while it closes, and acts once it has (share intake opens the chat). */
  open?: boolean
  onClosed?: () => void
}) {
  return (
    <Sheet
      open={open}
      onClosed={onClosed}
      onClose={props.onClose}
      desktopWidth="min(480px, 100%)"
      desktopHeight="min(640px, calc(100dvh - 32px))"
      fullScreenMobile
      testId={props.testId}
      ariaLabel={props.title}
      zIndex={zIndex}
    >
      <ChatPickPanel {...props} />
    </Sheet>
  )
}
