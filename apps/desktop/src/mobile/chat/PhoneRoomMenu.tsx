import { Children, useContext, useMemo, useRef, useState, type MouseEvent, type ReactElement, type ReactNode, type UIEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { Button } from '@/components/ui/Button'
import { DropdownMenu, MenuItem, MenuSearch, useMenuSearch } from '@/components/ui/Menu'
import type { AgentStatusLabel } from '@gugu/core/shared/agentStatusPresentation'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { useLongPress } from '@/hooks/useLongPress'
import { agentDisplayStatusText, agentStatusText } from '@/lib/agentStatusText'
import { CircleAlert } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { PhoneBottomSheetHeader } from '../PhoneBottomSheetHeader'
import { usePhoneDrawerDrag } from '../usePhoneDrawerDrag'
import { PhoneViewportContext, readPhonePage } from '../usePhoneViewport'
import './room-composer-catalog'
import './phone-room-composer.css'

/** Pulled this far down by its head, the drawer closes. */
const SWIPE_CLOSE = 64

/**
 * The menu a composer-row button opens on the phone (Topics, Agents): the shared menu, drawn as the compact bottom drawer
 * (tokens.css @@@phone-drawer): as wide as the page, flush with its bottom, under a soft shade. Its bottom is the bottom
 * of what the page shows, so with the keyboard up it stands on the keyboard (@@@phone-keyboard-inset). Its height is its
 * own, not its rows': a search that leaves fewer rows, or none, keeps the drawer where it is. Its head (the shared sheet
 * header) holds Close and is where a finger pulls it down; a press outside, Escape or Android back close it as well.
 * Opening it does not raise the keyboard: its search field takes the focus only when tapped (MenuSearch).
 * Its children are a search that stays and a `PhoneMenuList` that scrolls, or one `PhoneMenuState`.
 */
export function PhoneRoomMenu({ open, onOpenChange, control, label, children }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The `PhoneComposerControl` that opens it. */
  control: ReactElement<Record<string, unknown>>
  label: string
  children: ReactNode
}) {
  const { t } = useTranslation('mobileRoomControls')
  const shell = useContext(PhoneViewportContext)
  // @@@phone-room-drawer - the page's bottom edge, the keyboard's top while it is up (readPhonePage, as the composer sheet).
  const anchor = useMemo(() => ({
    getBoundingClientRect() {
      const { left, top, width, height } = readPhonePage(shell)
      return new DOMRect(left, top + height, width, 0)
    },
  }), [shell])
  const popup = useRef<HTMLDivElement>(null)
  const shade = useRef<HTMLDivElement>(null)
  const drag = usePhoneDrawerDrag({ drawer: popup, shade, onClose: () => onOpenChange(false), closeAt: SWIPE_CLOSE, stretch: 0.12 })
  return <DropdownMenu.Root open={open} onOpenChange={onOpenChange} modal={false}>
    <DropdownMenu.Trigger render={control} />
    <DropdownMenu.Content ref={popup} side="top" align="start" sideOffset={0} collisionPadding={0} anchor={anchor} aria-label={label} data-testid="phone-room-controls-sheet"
      backdropRef={shade} backdropClassName="gg-phone-room-shade" className="gg-phone-room-menu" data-keyboard={shell?.keyboardVisible || undefined}>
      <div className="gg-phone-room-menu-head" data-testid="phone-room-controls-sheet-head" {...drag.head}>
        <PhoneBottomSheetHeader compact title={label} closeLabel={t('close')} onClose={() => onOpenChange(false)}
          closeButtonProps={{ 'data-testid': 'phone-room-controls-sheet-close' }} />
      </div>
      {children}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}

/** A room may have a thousand agents or topics; drawn all at once they hold the drawer back for seconds. */
const FIRST_ROWS = 40
const MORE_ROWS = 80

/** What scrolls in the drawer: the rows, under a search that stays. A long list is drawn as it is scrolled: the first rows
 * at once, more while the end of the drawn ones is within two heights of the list. */
export function PhoneMenuList({ children }: { children: ReactNode }) {
  const [drawn, setDrawn] = useState(FIRST_ROWS)
  const rows = Children.toArray(children)
  const more = ({ currentTarget: list }: UIEvent<HTMLElement>) => {
    if (list.scrollHeight - list.scrollTop - list.clientHeight < list.clientHeight * 2) setDrawn(count => count + MORE_ROWS)
  }
  return <div className="gg-phone-room-menu-list" onScroll={rows.length > drawn ? more : undefined}>{rows.slice(0, drawn)}</div>
}

/** What the drawer says in place of rows: what it waits for, why it has none (with a way to try again), or that there are none. */
export function PhoneMenuState({ kind, title, hint, onRetry }: { kind: 'loading' | 'failed' | 'empty'; title: string; hint?: string; onRetry?: () => void }) {
  const { t } = useTranslation('mobileRoomControls')
  return <PhoneMenuList><div className="gg-phone-menu-state" data-kind={kind}>
    {kind === 'loading' ? <AwaitingNetwork><LoadingIndicator size="inline" /><span role="status">{title}</span></AwaitingNetwork> : <>
      {kind === 'failed' && <CircleAlert size={20} aria-hidden />}
      <span role={kind === 'failed' ? 'alert' : undefined}>{title}</span>
      {hint && <small>{hint}</small>}
      {onRetry && <Button variant="secondary" onClick={onRetry}>{t('retry')}</Button>}
    </>}
  </div></PhoneMenuList>
}

/** The rows of a menu that may be long: the shared search field over them once there are enough (useMenuSearch). */
export function PhoneMenuRows<T>({ items, nameOf, children }: { items: readonly T[]; nameOf: (item: T) => string; children: (item: T) => ReactNode }) {
  const { t } = useTranslation('messaging')
  const { search, shown } = useMenuSearch(items, nameOf)
  return <>{search && <MenuSearch {...search} clearLabel={t('chatList.clearSearch')} />}<PhoneMenuList>{shown.map(children)}</PhoneMenuList></>
}

/** An agent as a menu row: avatar (its status is the badge), name, and in words only a status that is live.
 * With `onLongPress` a held finger is that second action; the system's own long-press menu and text selection stay out. */
export function PhoneAgentMenuItem({ name, seed, avatar, status, waitsFor, row, onClick, onLongPress }: {
  name: string; seed: string; avatar?: string | null; status?: AgentDisplayStatus
  /** What an agent that needs you waits for, when that is known (useAgentWaitLabel); without it the words say only that it needs you. */
  waitsFor?: AgentStatusLabel | null
  /** Attributes of the row element (test id, ids). */
  row: Record<`data-${string}`, string | undefined>
  onClick: () => void
  onLongPress?: () => void
}) {
  const longPress = useLongPress(() => { dropLiftEvents(); onLongPress?.() })
  const words = status === 'needs_user' && waitsFor ? agentStatusText(waitsFor) : status === 'working' || status === 'needs_user' ? agentDisplayStatusText(status) : undefined
  const held = onLongPress && { ...longPress, className: 'gg-phone-menu-held', onContextMenu: (event: MouseEvent) => event.preventDefault() }
  return <MenuItem icon={<Avatar name={name} seed={seed} avatarUrl={avatar} isAgent agentStatus={status} size={24} />} render={<div {...row} {...held} />} onClick={onClick}
    mark={words && <span className="gg-phone-menu-status">{words}</span>}>{name}</MenuItem>
}

// @@@held-lift - a long press may close the menu under the finger, and then the row, with the touchend guard useLongPress
// keeps on it, is gone when the finger lifts: the mouse events and the click of that lift would go to whatever the menu
// covered and take the focus from the draft, and the system's long press of the still-held finger would open the menu of
// the message under it. They are dropped until the next press begins.
function dropLiftEvents() {
  const drop = (event: Event) => { event.preventDefault(); event.stopPropagation() }
  const lift = ['mousedown', 'click', 'contextmenu'] as const
  for (const type of lift) window.addEventListener(type, drop, true)
  window.addEventListener('pointerdown', () => { for (const type of lift) window.removeEventListener(type, drop, true) }, { capture: true, once: true })
}
