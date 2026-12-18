import { useMemo, useRef, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { Avatar } from '@/components/Avatar'
import { DropdownMenu, MenuItem, MenuSearch, searchableMenuClassName, useMenuSearch } from '@/components/ui/Menu'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { agentDisplayStatusText } from '@/lib/agentStatusText'
import { useLongPress } from '@/hooks/useLongPress'
import './phone-room-composer.css'

/**
 * The menu a composer-row button opens on the phone (Topics, Agents): the shared menu, growing from its button, which
 * is its Trigger. No shade, title or close button: a press outside, Escape or Android back closes it.
 */
export function PhoneRoomMenu({ belowDraft, open, onOpenChange, control, label, children }: {
  belowDraft?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The `PhoneComposerControl` that opens it. */
  control: ReactElement<Record<string, unknown>>
  label: string
  children: ReactNode
}) {
  const button = useRef<HTMLButtonElement>(null)
  // @@@phone-room-menu-anchor - while the keyboard is up (the menu's own search) the button row is hidden, so the button
  // has no box. The menu then stands where the row was: on the top edge of what the row sits in, at the button's last x.
  const last = useRef({ left: 0, width: 0 })
  const anchor = useMemo(() => ({
    get contextElement() { return button.current?.closest('[data-phone-composer-controls]')?.parentElement ?? undefined },
    getBoundingClientRect() {
      const box = button.current?.getBoundingClientRect()
      if (box?.width) {
        last.current = { left: box.left, width: box.width }
        const draft = belowDraft && button.current?.closest('[data-slot="composer"]')?.querySelector('[data-slot="composer-bar"]')
        return draft ? new DOMRect(box.left, draft.getBoundingClientRect().top, box.width, 0) : box
      }
      const top = this.contextElement?.getBoundingClientRect().top ?? 0
      return new DOMRect(last.current.left, top, last.current.width, 0)
    },
  }), [belowDraft])
  return <DropdownMenu.Root open={open} onOpenChange={onOpenChange} modal={false}>
    <DropdownMenu.Trigger ref={button} render={control} />
    <DropdownMenu.Content side="top" sideOffset={belowDraft ? 8 : undefined} anchor={anchor} aria-label={label} data-testid="phone-room-controls-sheet"
      className={`${searchableMenuClassName} gg-phone-room-menu`}>
      {children}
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
