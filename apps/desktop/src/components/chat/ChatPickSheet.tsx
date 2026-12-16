import { useRef, type ChangeEvent, type CSSProperties, type KeyboardEventHandler, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { X } from '@/lib/icons'
import type { PickedSection, PickItem } from '@/lib/pick/pickSections'
import { useMobileShell } from '../../hooks/useMobileShell'
import { SelectionCheckbox } from '../contacts/ContactSearch'
import { PickList } from '../pick/PickList'
import { usePickKeys } from '../pick/usePickKeys'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { ListRow } from '../ui/ListRow'
import { SearchField } from '../ui/SearchField'
import { Sheet } from '../ui/Sheet'
import { highlightText } from './highlightText'
import './phone-details.css'

interface ChatPickSheetProps {
  title: string
  mobileLeadingTitle?: boolean
  mobileForward?: boolean
  onClose: () => void
  testId: string
  /** What is offered, as `pickSections` made it. */
  sections: readonly PickedSection<PickItem>[]
  selected: ReadonlySet<string>
  onToggle: (id: string) => void
  query: string
  onQuery: (query: string) => void
  placeholder: string
  /** Said where no row is left. */
  empty: ReactNode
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
  /** One chat per pick: a tap picks it (`onToggle`), rows carry no tick and no foot. Default: several, ticked. */
  single?: boolean
  /** In the title bar, before the close button (forwarding: the 「多选」 switch). */
  headerAction?: ReactNode
  /** A source selector beside the list on wider desktop sheets. */
  sources?: ReactNode
  /** 「更多话题」 or 「还有更多」 pressed: draw all of that group's topics, or of that section. */
  onMore?: (id: string) => void
  /** Stacking order, as Sheet's: only a sheet mounted outside the surface it serves names its layer. */
  zIndex?: number | string
  /** As Sheet's: a host that keeps the sheet mounted while it closes, and acts once it has (share intake opens the chat). */
  open?: boolean
  /** Phone pickers focus the sheet frame unless this caller explicitly opts out. */
  mobileFocusFrame?: boolean
  /** A visible clear control next to the search pill, on phone Share Intake only. */
  mobileSearchClear?: boolean
  onClosed?: () => void
}

// The topic sub-row of the chat list (TopicSubRow): indented onto the `.gg-topic-subrows` rail, the topic mark for an avatar.
const TOPIC_ROW_STYLE: CSSProperties = { paddingLeft: 40 }
const focusPickerFrame = (mobile: boolean, enabled?: boolean) => mobile && enabled !== false

function pickerMode(props: ChatPickSheetProps, mobile: boolean) {
  const forward = Boolean(mobile && props.mobileForward)
  const share = Boolean(mobile && props.mobileSearchClear)
  return {
    forward,
    avatarSize: mobile ? (share ? 36 : 'md') : 'sm',
    bodyClass: cn('flex min-h-0 flex-1 flex-col', share && 'gg-phone-share-picker', forward && 'gg-phone-forward-picker'),
  } as const
}

/** Shared by forwarding, places and dispatch. Callers supply search results, content and pick actions. */
export function ChatPickSheet(props: ChatPickSheetProps) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const { sections, selected, query, single = false } = props
  const { forward, avatarSize, bodyClass } = pickerMode(props, mobile)
  const keys = usePickKeys(sections, query, !mobile && query.trim() !== '')
  // A chip outlives the search that hid its row.
  const seen = useRef(new Map<string, PickItem>()).current
  for (const { rows } of sections) for (const { item, topics } of rows) for (const one of [item, ...topics]) seen.set(one.id, one)
  const renderRow = (item: PickItem, topic: boolean): ReactNode => {
    const checked = selected.has(item.id)
    return <ListRow
      data-pick-row={item.id}
      role="option"
      aria-selected={checked}
      tabIndex={0}
      className="focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.nativeEvent.isComposing ||
            (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        if (!event.repeat) props.onToggle(item.id)
      }}
      selected={item.id === keys.active}
      mobile={mobile}
      style={topic && !forward ? TOPIC_ROW_STYLE : undefined}
      onClick={() => props.onToggle(item.id)}
      leading={<>{!single && <SelectionCheckbox checked={checked} />}{item.face(avatarSize)}</>}
      title={highlightText(item.name, query.trim())}
      accessory={item.badge}
      meta={item.trailing}
      subtitle={topic && !forward ? undefined : item.hint}
    />
  }
  const list = (
    <div ref={keys.setList} role="listbox" aria-multiselectable={!single} hidden={props.listHidden} className="min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-[var(--border-subtle)] !px-2 !pb-3">
      {!query.trim() && props.top}
      {sections.length === 0
        ? <p className="!m-0 !p-8 text-center text-[length:var(--font-body)] text-[var(--muted-fg)]">{props.empty}</p>
        : <PickList sections={sections} row={renderRow} onMore={(id) => props.onMore?.(id)} />}
    </div>
  )
  const chips = single ? [] : [...selected].flatMap((id) => seen.get(id) ?? [])
  return (
    <Sheet
      open={props.open}
      onClosed={props.onClosed}
      onClose={props.onClose}
      desktopWidth={props.sources ? 'min(704px, 100%)' : 'min(480px, 100%)'}
      desktopHeight="min(640px, calc(100dvh - 32px))"
      fullScreenMobile
      focusFrame={focusPickerFrame(mobile, props.mobileFocusFrame)}
      testId={props.testId}
      ariaLabel={props.title}
      zIndex={props.zIndex}
    >
      <div className={bodyClass}>
        {pickerHeader(props, mobile, t('common.close'))}
        <div className={cn('flex flex-col gap-2 !pb-2', mobile ? '!px-3' : '!px-5')}>
          {props.above}
          <PickerSearch props={props} mobile={mobile} clearLabel={t('chatList.clearSearch')} onKeyDown={keys.onKeyDown} />
        </div>
        {chips.length > 0 ? (
          <div className={cn('flex shrink-0 gap-2 overflow-x-auto !pb-2', mobile ? '!px-3' : '!px-5')}>
            {chips.map((row) => (
              <Button key={row.id} variant="secondary" size="sm" onClick={() => props.onToggle(row.id)} className="shrink-0 gap-2 !rounded-[var(--radius-capsule)] !pl-1">
                {row.face('xs')}
                <span className="max-w-[160px] truncate">{row.name}</span><X size={12} />
              </Button>
            ))}
          </div>
        ) : null}
        {props.sources ? <div className="flex min-h-0 flex-1">{props.sources}{list}</div> : list}
        {props.below}
        {props.error ? <p role="alert" className="!m-0 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{props.error}</p> : null}
        {pickerFooter(props, mobile)}
      </div>
    </Sheet>
  )
}

function PickerSearch({ props, mobile, clearLabel, onKeyDown }: {
  props: ChatPickSheetProps
  mobile: boolean
  clearLabel: string
  onKeyDown: KeyboardEventHandler<HTMLInputElement>
}) {
  const clear = () => props.onQuery('')
  const fieldProps = {
    value: props.query,
    onChange: (event: ChangeEvent<HTMLInputElement>) => props.onQuery(event.target.value),
    placeholder: props.placeholder,
    autoFocus: !mobile,
    onKeyDown,
  }
  if (mobile && props.mobileForward) return <div className="gg-phone-forward-search">
    <SearchField {...fieldProps} variant="nav" />
    <IconButton aria-label={clearLabel} onClick={clear}><X size={16} /></IconButton>
  </div>
  if (!mobile || !props.mobileSearchClear) return <SearchField {...fieldProps} clearLabel={clearLabel} onClear={clear} />
  return <div data-share-intake-search="">
    <SearchField {...fieldProps} />
    <IconButton aria-label={clearLabel} onClick={clear} disabled={!props.query} className="gg-share-search-clear" data-testid="share-intake-search-clear"><X size={18} /></IconButton>
  </div>
}

function pickerHeader(props: ChatPickSheetProps, mobile: boolean, closeLabel: string) {
  const leadingTitle = mobile && props.mobileLeadingTitle
  const close = <IconButton data-phone-header-round={mobile ? '' : undefined} aria-label={closeLabel} onClick={props.onClose}><X size={18} /></IconButton>
  return (
    <div data-phone-header-row={mobile ? '' : undefined} className={cn('gg-chat-picker-header flex items-center gap-2', mobile ? '!px-3 shrink-0' : '!px-5 !pt-4 !pb-3', leadingTitle && 'gg-phone-pick-header')}>
      {mobile ? close : null}
      <h3 className={cn('m-0 min-w-0 flex-1 truncate text-[length:var(--font-heading)] font-semibold text-[var(--fg)]', mobile && !leadingTitle && 'text-center')}>{props.title}</h3>
      {props.headerAction}
      {mobile ? (props.headerAction ? null : <span aria-hidden className="w-[var(--control-h-touch)] shrink-0" />) : close}
    </div>
  )
}

function pickerFooter(props: ChatPickSheetProps, mobile: boolean) {
  if (props.single) return null
  const action = (
    <Button variant="primary" size={mobile ? 'lg' : 'md'} onClick={props.onAction} disabled={props.actionDisabled} data-testid={`${props.testId}-action`}
      className={mobile ? 'flex-1' : undefined}>
      {props.actionLabel}
    </Button>
  )
  return mobile ? (
    <div className="flex shrink-0 border-t border-[var(--border-subtle)] !px-3 !py-2">{action}</div>
  ) : (
    <div className="flex shrink-0 items-center justify-end gap-3 border-t border-[var(--border-subtle)] !px-5 !py-3">
      <span className="min-w-0 flex-1 truncate text-[length:var(--font-caption)] text-[var(--muted-fg)]">{props.picked}</span>
      {action}
    </div>
  )
}
