import { useContext, useMemo, useRef, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { IconButton } from '@/components/ui/IconButton'
import { DropdownMenu, MenuItem, MenuSearch, useMenuSearch } from '@/components/ui/Menu'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { agentDisplayStatusText } from '@/lib/agentStatusText'
import { X } from '@/lib/icons'
import { useLongPress } from '@/hooks/useLongPress'
import { PhoneViewportContext } from '../usePhoneViewport'
import './room-composer-catalog'
import './phone-room-composer.css'

/** How far a finger drags the drawer's head down before it lets go of the drawer. */
const SWIPE_CLOSE = 64

/**
 * The menu a composer-row button opens on the phone (Topics, Agents): the shared menu, drawn as the composer's bottom
 * drawer (PhoneComposerSheet's: 12px from the sides, 8px over the bottom of the page, under a soft shade). Its bottom is
 * the bottom of what the page shows, so with the keyboard up it stands on the keyboard (@@@phone-keyboard-inset). Its
 * height is its own, not its rows': a search that leaves fewer rows, or none, keeps the drawer where it is. Its title
 * row holds Close and is where a finger swipes it down; a press outside, Escape or Android back close it as well.
 * Opening it does not raise the keyboard: its search field takes the focus only when tapped (MenuSearch).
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
  const shellHeight = shell?.viewportHeight ?? null, shellTop = shell?.viewportOffsetTop ?? 0
  // @@@phone-room-drawer - the page's bottom edge, the keyboard's top while it is up: the App's keyboard does not
  // shrink the WebView, so the shell's reading of it is used, as the composer sheet does.
  const anchor = useMemo(() => ({
    getBoundingClientRect() {
      const viewport = window.visualViewport
      const left = viewport?.offsetLeft ?? 0, width = viewport?.width ?? innerWidth
      const bottom = shellHeight === null ? (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight) : shellTop + shellHeight
      return new DOMRect(left + 12, bottom - 8, Math.max(0, width - 24), 0)
    },
  }), [shellHeight, shellTop])
  const popup = useRef<HTMLDivElement>(null)
  // The drawer follows a finger that went down on its head until it lifts, wherever it moves; far enough down, it closes
  // from where the finger left it, else it settles back.
  const swipe = (event: PointerEvent<HTMLDivElement>) => {
    const target = popup.current
    if (!target || (event.target as Element).closest('button')) return
    const id = event.pointerId, from = event.clientY
    let dy = 0
    target.setAttribute('data-dragging', '')
    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== id) return
      dy = Math.max(0, next.clientY - from)
      target.style.translate = `0 ${dy}px`
    }
    const end = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== id) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      target.removeAttribute('data-dragging')
      if (next.type === 'pointerup' && dy >= SWIPE_CLOSE) onOpenChange(false)
      else target.style.removeProperty('translate')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }
  return <DropdownMenu.Root open={open} onOpenChange={onOpenChange} modal={false}>
    <DropdownMenu.Trigger render={control} />
    <DropdownMenu.Content ref={popup} side="top" align="start" sideOffset={0} anchor={anchor} aria-label={label} data-testid="phone-room-controls-sheet"
      backdropClassName="gg-phone-room-shade" className="gg-phone-room-menu">
      <div className="gg-phone-room-menu-head" data-testid="phone-room-controls-sheet-head" onPointerDown={swipe}>
        <span className="gg-phone-room-menu-title">{label}</span>
        <IconButton size="lg" tabIndex={-1} aria-label={t('close')} className="gg-phone-composer-sheet-close" data-testid="phone-room-controls-sheet-close" onClick={() => onOpenChange(false)}><X /></IconButton>
      </div>
      <div className="gg-phone-room-menu-list">{children}</div>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}

/** The rows of a menu that may be long: the shared search field over them once there are enough (useMenuSearch). */
export function PhoneMenuRows<T>({ items, nameOf, children }: { items: readonly T[]; nameOf: (item: T) => string; children: (item: T) => ReactNode }) {
  const { search, shown } = useMenuSearch(items, nameOf)
  return <>{search && <MenuSearch {...search} />}{shown.map(children)}</>
}

/** An agent as a menu row: avatar (its status is the badge), name, and in words only a status that is live.
 * With `onLongPress` a held finger is that second action; the system's own long-press menu and text selection stay out. */
export function PhoneAgentMenuItem({ name, seed, avatar, status, row, onClick, onLongPress }: {
  name: string; seed: string; avatar?: string | null; status?: AgentDisplayStatus
  /** Attributes of the row element (test id, ids). */
  row: Record<`data-${string}`, string | undefined>
  onClick: () => void
  onLongPress?: () => void
}) {
  const longPress = useLongPress(() => { dropLiftEvents(); onLongPress?.() })
  const held = onLongPress && { ...longPress, className: 'gg-phone-menu-held', onContextMenu: (event: MouseEvent) => event.preventDefault() }
  return <MenuItem icon={<Avatar name={name} seed={seed} avatarUrl={avatar} isAgent agentStatus={status} size={24} />} render={<div {...row} {...held} />} onClick={onClick}
    mark={status === 'working' || status === 'needs_user' ? <span className="text-[var(--live-light)]">{agentDisplayStatusText(status)}</span> : undefined}>{name}</MenuItem>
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
