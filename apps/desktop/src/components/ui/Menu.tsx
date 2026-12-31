/* eslint-disable react-refresh/only-export-components -- compound component namespaces are intentional. */

/**
 * Gugu menu composition: Base UI behavior + Gugu-owned tokens and styling.
 *
 * A menu opened FROM A BUTTON is `DropdownMenu` with that button as its Trigger (see `DropdownMenu` below): Base UI then
 * owns open, close, re-press and focus. `Menu` is for menus no button owns: a context menu at the pointer (`x/y`), or one
 * pinned to the row that was long-pressed / right-clicked (`anchor`). ❌ `Menu anchor={button}`: the button sits outside
 * the menu, so its pointerdown closes the menu and its click opens it again.
 * Either way the menu follows its anchor on scroll/resize. ❌ Snapshotting getBoundingClientRect() into x/y for an element.
 * Collision handling is Base UI's alone (flip the side, shift along it); ❌ pre-flip by hand-estimated heights.
 */
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu'
import { detectPlatform, matchesKeyboardEvent, type Hotkey } from '@tanstack/react-hotkeys'
import { Children, useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type Ref, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { Check, ChevronLeft, ChevronRight, Search, X } from '@/lib/icons'
import * as menu from '@gugu/session-ui/styles/recipes/menu'
import { useBackLayer } from './sheetStack'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useUiPortalContainer, useUiPopupZIndex, OpenLayer, menuShowsSearch } from '@gugu/session-ui/react/primitives'
import { useOverlayScrimRef, useProbedRef } from '@/lib/overlayOcclusion'
import { IconButton } from './IconButton'
import { TooltipContent, TooltipRoot, TooltipTrigger } from './Tooltip'

// @@@menu-variants - The look of a menu is one recipe, shared with the composer's menus in session-ui (@@@one-menu-look):
// surface, row, icon slot, trailing check, separator, search field. The `gg-menu*` class names stay as stable anchors
// (Sidebar.css targets `.gg-sidebar-profile-actions .gg-menu-item-icon > svg`); they carry no style.
const menuPopup = cn('gg-menu', menu.menuSurface)
// Ordinary popup widths do not depend on the current rows. Both retain Base UI's collision allowance.
const viewportMenuWidth = 'max-w-[calc(100vw-16px)]'
// A phone has no hover to show a cut label's tooltip (MenuTextLabel): there a menu takes its rows' width, 240 at least.
const mainMenuWidth = 'w-[240px] [:root[data-phone-root]_&]:w-max [:root[data-phone-root]_&]:min-w-[240px]'
const submenuWidth = 'w-[200px]'
// A list of computers (`fitRows`): as wide as its rows, up to a bound, because the name is what a person picks by.
const fitRowsWidth = 'w-max max-w-[min(420px,calc(100vw-16px))]'
const mainMenuPopup = cn(menuPopup, mainMenuWidth, viewportMenuWidth)
const submenuPopup = cn(menuPopup, submenuWidth, viewportMenuWidth)
// With an icon and a product edition, reserve space before async choices arrive.
const wideSubmenuPopup = cn(menuPopup, 'w-[260px]', viewportMenuWidth)
const menuItem = cn('gg-menu-item', menu.menuRow)
const menuItemIcon = cn('gg-menu-item-icon', menu.menuRowIcon)
const menuItemLabel = cn('gg-menu-item-label', menu.menuRowLabel)

/**
 * 给自己画列表框的地方(输入框下面的下拉建议,role=listbox)复用菜单的外观:同一张浮层、同一种行,
 * 行的高亮同样挂 `data-highlighted`。❌ 另起一套下拉样式。
 * 浮层要 portal 出去(同菜单),❌ 画在面板里 —— 面板里后画的兄弟会盖在它上面、滚动容器会裁它。
 */
export const menuSurfaceClassName = menuPopup
export const menuRowClassName = menuItem
export const menuRowLabelClassName = menuItemLabel
/** A row that is a plain button in a popup that is not a Base UI menu (a picker with a header, a list beside a field):
 * highlighted on hover and on keyboard focus as a menu row is, ❌ the global focus ring. */
export const menuButtonRowClassName = cn(menuItem, menu.menuButtonRow)
/** The chosen row's trailing check, for a list of plain button rows (a Base UI row draws it from `checked`). */
export const menuRowCheckClassName = menu.menuRowCheck
/** A plain button row's 20px icon slot, its trailing hint (a key, a ›) and the line between groups, for a popup that is not
 * a Base UI menu (my menu at the sidebar's foot): the same pieces a menu row draws (@@@one-menu-look). */
export const menuRowIconClassName = menuItemIcon
export const menuRowTrailingClassName = menu.menuRowTrailing
export const menuSeparatorClassName = cn('gg-menu-separator', menu.menuSeparator)
const menuInset = 'data-[inset=true]:[padding-inline-start:2rem]'

export function useMenuLayerStyle(override?: number | string) {
  const inherited = useUiPopupZIndex('var(--z-menu)')
  return { zIndex: override ?? inherited }
}

/**
 * A row's name and, right after it on the same baseline, its state in a word (offline, installed…). ❌ The state at the
 * row's far edge: across the gap it reads as nobody's. A long name is cut before the state; a long state takes about half
 * the line at most, ❌ squeezing the name out. The state keeps the look its caller gives it (`menuRowStateClassName` when
 * it has none of its own). `title`: the name as a native title, for a row outside a menu item; a `MenuItem` takes its own
 * `title` instead, which shows in Gugu's Tooltip.
 */
export const menuRowStateClassName = 'text-[length:var(--font-caption)] text-[var(--menu-icon)]'

export function MenuRowName({ title, state, children }: { title?: string; state?: ReactNode; children: ReactNode }) {
  return <span className="flex min-w-0 flex-1 items-baseline gap-2">
    <span className="min-w-0 truncate" title={title}>{children}</span>
    {state ? <span className="max-w-[55%] shrink-0 truncate">{state}</span> : null}
  </span>
}

/** A row the size of a menu item that is not one: a placeholder while the items are not known, or why they are not. */
export function MenuRow({ children }: { children: ReactNode }) {
  return <div className={cn(menuItem, 'cursor-default')}>{children}</div>
}

/** A pointer coordinate (context menu) or the element the menu was opened from. */
type MenuAnchorProps =
  | { /** Pointer x of a context-menu gesture. */ x: number; /** Pointer y. */ y: number; anchor?: never }
  | { /** The long-pressed / right-clicked row (or its ref); Base UI keeps the menu attached to it. Never a button: that is a `DropdownMenu.Trigger`. */ anchor: Element | RefObject<Element | null>; x?: never; y?: never }

type MenuProps = MenuAnchorProps & {
  /** Stacking order. An explicit layer is used as given; the default is var(--z-menu), above the sheet it is opened in. */
  zIndex?: number | string
  style?: CSSProperties
  children: ReactNode
  /** Called for outside press, Escape, item selection, or another Base UI close request. */
  onClose?: (details?: { reason: string; event: Event }) => void
  /** Accessible name for non-standard menu contents such as the quick reaction picker. */
  ariaLabel?: string
  /** Default true. Keep the Menu mounted and flip this to false to let the popup play its exit animation. */
  open?: boolean
  /** Replaces the default menu surface: the caller draws its own popup (the phone long-press layer). */
  popupClassName?: string
  popupRef?: (popup: HTMLDivElement | null) => void
  /** Renders a backdrop beneath the popup; a press on it is an outside press. */
  backdropClassName?: string
}

// 按钮锚点离按钮 6px(与 DropdownMenu 同);指针锚点贴着指针。
const ELEMENT_ANCHOR_OFFSET = 6

export function Menu({
  x,
  y,
  anchor: elementAnchor,
  zIndex: zIndexProp,
  style,
  children,
  onClose,
  ariaLabel,
  open = true,
  popupClassName,
  popupRef,
  backdropClassName,
}: MenuProps) {
  const portalContainer = useUiPortalContainer()
  const layerStyle = useMenuLayerStyle(zIndexProp)
  const probe = useProbedRef<HTMLDivElement>('app-menu', popupRef)
  const scrim = useOverlayScrimRef<HTMLDivElement>()
  const pointAnchor = useMemo(() => (
    elementAnchor || x === undefined || y === undefined
      ? null
      : { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }
  ), [elementAnchor, x, y])
  // 开着的菜单也是盖在页面上的一层:安卓返回键先关它,❌ 让底下的页面退走、菜单浮在列表上。
  useBackLayer(onClose, open)
  // 用键盘关(Esc / 回车选中)⇒ 焦点回到打开前那个元素(输入框里右键 → Esc,光标还在输入框);隐藏 Trigger 接不住焦点。
  // 指针关 ⇒ 不搬焦点:点到哪焦点就在哪,手机「选择文字」刚选中的文字也不会被抢走。
  const [returnFocus] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const finalFocus = (closeType: string) => closeType === 'keyboard' && returnFocus?.isConnected ? returnFocus : false

  return (
    // @@@menu-root-node - only a Trigger (or a context-menu root) registers the menu's floating node; without one a
    // MenuSubmenu opening reads as a sibling and closes the menu. The hidden Trigger is that registration.
    // ❌ ContextMenu.Root here: opened through `open`, it never sees a contextmenu event, so it treats every open as a
    // touch long press — modal, and outside presses ignored for 500ms (a quick click elsewhere left the menu open).
    <MenuPrimitive.Root
      open={open}
      modal={false}
      onOpenChange={(open, details) => {
        if (!open) onClose?.(details)
      }}
    >
      <MenuPrimitive.Trigger nativeButton={false} render={<span hidden />} />
      <MenuPrimitive.Portal container={portalContainer}>
        {backdropClassName && <MenuPrimitive.Backdrop ref={scrim} className={backdropClassName} />}
        <MenuPrimitive.Positioner
          className="gg-menu-positioner outline-none"
          anchor={elementAnchor ?? pointAnchor}
          positionMethod="fixed"
          side="bottom"
          align="start"
          sideOffset={elementAnchor ? ELEMENT_ANCHOR_OFFSET : 0}
          collisionPadding={8}
          // 放不下就翻到另一侧(下 → 上),沿边平移对齐;与 EmojiQuickPicker 同一套。
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
          // 两侧都放不下(手机长按一条比屏幕剩余空间还高的气泡)就压着锚点滑回屏内,❌ 翻到屏幕外。
          sticky
          style={layerStyle}
        >
          <OpenLayer />
          <MenuPrimitive.Popup
            ref={probe}
            finalFocus={finalFocus}
            className={popupClassName ?? mainMenuPopup}
            data-occludes-browser-page
            aria-label={ariaLabel}
            style={style}
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

/** Measure the actual label on hover instead of guessing from its length or the menu tier. */
function MenuTextLabel({ children, hint, truncate = true }: { children: ReactNode; hint?: ReactNode; truncate?: boolean }) {
  const label = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<ReactNode>()
  const trigger = <span ref={label} className={cn(menuItemLabel, truncate && 'block truncate')}>{children}</span>
  if (hint === '' || hint === null) return trigger
  return <TooltipRoot disableHoverablePopup open={open} onOpenChange={next => {
    if (!next) return setOpen(false)
    const element = label.current
    const content = hint ?? (element && element.scrollWidth > element.clientWidth ? element.textContent?.trim() : undefined)
    if (content) { setText(content); setOpen(true) }
  }}>
    <TooltipTrigger render={trigger} />
    <TooltipContent className="whitespace-normal wrap-anywhere">{text}</TooltipContent>
  </TooltipRoot>
}

/** A non-clickable trigger around a menu item retains hover even when the item itself is disabled. */
function MenuRowHint({ hint, children }: { hint: ReactNode; children: ReactNode }) {
  return <TooltipRoot disableHoverablePopup>
    <TooltipTrigger render={<div role="presentation" />}>{children}</TooltipTrigger>
    <TooltipContent className="whitespace-normal wrap-anywhere">{hint}</TooltipContent>
  </TooltipRoot>
}

function isPlainLabel(value: ReactNode): value is string | number {
  return typeof value === 'string' || typeof value === 'number'
}

// Split menu wrappers can include an icon or a trailing shortcut alongside their text. Keep those siblings out of its clip box.
function menuInlineLabel(children: ReactNode, hint?: string) {
  const parts = Children.toArray(children)
  const labelIndex = parts.findIndex(part => isPlainLabel(part) && String(part).trim())
  if (labelIndex < 0) return hint ? <MenuTextLabel hint={hint} truncate={false}>{children}</MenuTextLabel> : children
  return parts.map((part, index) => index === labelIndex ? <MenuTextLabel key="menu-label" hint={hint}>{part}</MenuTextLabel> : part)
}

interface MenuItemProps {
  /** 20px icon slot (e.g. a Solar icon from `@/lib/icons`). */
  icon?: ReactNode
  danger?: boolean
  disabled?: boolean
  /** Existing explanation, rendered in Gugu's Tooltip rather than as a native title. */
  title?: string
  /** A compound row's details, shown on hover even when the row is disabled. */
  tooltip?: ReactNode
  className?: string
  style?: CSSProperties
  /** Test hook or product-specific DOM metadata. */
  'data-testid'?: string
  /** Optional element override, e.g. a semantic button in a trigger-anchored menu. */
  render?: MenuPrimitive.Item.Props['render']
  /** Required when `render` resolves to a native `<button>`. */
  nativeButton?: MenuPrimitive.Item.Props['nativeButton']
  /**
   * 右对齐的快捷键提示(应用菜单那种「粘贴  Ctrl+V」)。只写**真的按得出来**的组合 ——
   * 这一格只是文字,不注册任何按键;要菜单开着时按得出来、作用在这一行上,给 `hotkey`。
   */
  shortcut?: string
  /** Pressed while the row is in an open menu, it picks the row: the object the menu is about, ❌ whatever is selected behind it. */
  hotkey?: Hotkey | null
  /** What the row holds for you at its trailing edge (a topic's red @N or grey dot); unlike `shortcut`, read aloud. */
  mark?: ReactNode
  /** false = 点了菜单不收(如话题行的置顶开关);默认点了就收。 */
  closeOnClick?: boolean
  /** One of a choice: the chosen row carries a check at its trailing edge (as the session radio rows), so the labels of
   * a choice share one left edge with every other row. ❌ A leading tick column. */
  checked?: boolean
  /** Opens a nested list in the menu's place (a phone's submenu): the row ends in the same › as a MenuSubmenu row. */
  submenu?: boolean
  onClick?: () => void
  children: ReactNode
}

/** The row is drawn only while its menu is open, so it listens only then. */
function useRowHotkey(row: RefObject<HTMLElement | null>, hotkey: Hotkey | null | undefined) {
  useEffect(() => {
    const doc = row.current?.ownerDocument
    if (!doc || !hotkey) return
    const press = (event: KeyboardEvent) => {
      if (event.repeat || !matchesKeyboardEvent(event, hotkey, detectPlatform())) return
      event.preventDefault()
      event.stopPropagation()
      row.current?.click()
    }
    doc.addEventListener('keydown', press, true)
    return () => doc.removeEventListener('keydown', press, true)
  }, [row, hotkey])
}

export function MenuItem({ icon, danger, disabled, title, tooltip, className, style, 'data-testid': testId, render, nativeButton, shortcut, hotkey, mark, closeOnClick, checked, submenu, onClick, children }: MenuItemProps) {
  const row = useRef<HTMLDivElement>(null)
  useRowHotkey(row, disabled ? null : hotkey)
  const item = (
    <MenuPrimitive.Item
      ref={row}
      {...(checked === undefined ? {} : { role: 'menuitemradio', 'aria-checked': checked })}
      className={cn('group/menu-item', menuItem, className)}
      style={style}
      data-variant={danger ? 'danger' : 'default'}
      data-testid={testId}
      disabled={disabled}
      render={render}
      nativeButton={nativeButton}
      closeOnClick={closeOnClick}
      onClick={onClick}
    >
      {icon != null && <span className={menuItemIcon}>{icon}</span>}
      {isPlainLabel(children) || title !== undefined
        ? <MenuTextLabel hint={tooltip === undefined ? title : null} truncate={isPlainLabel(children)}>{children}</MenuTextLabel>
        : <span className={menuItemLabel}>{children}</span>}
      {shortcut != null && (
        <span className={cn('gg-menu-item-shortcut ms-6', menu.menuRowTrailing)} aria-hidden="true">
          {shortcut}
        </span>
      )}
      {mark != null && <span className={cn('gg-menu-item-mark', menu.menuRowTrailing)}>{mark}</span>}
      {checked && <Check size={16} aria-hidden className={cn('gg-menu-item-check', menu.menuRowCheck)} />}
      {submenu && <ChevronRight size={14} aria-hidden className={menu.menuRowChevron} />}
    </MenuPrimitive.Item>
  )
  return tooltip ? <MenuRowHint hint={tooltip}>{item}</MenuRowHint> : item
}

// 子菜单与父菜单同一个高度上限(@@@menu-height):群页头 ⋯ →「话题」话题一多就一直往下撑出窗口(owner 10-28)。
/** The height cap of a long menu (@@@menu-long-list). Goes on the menu's popup. */
export const searchableMenuClassName = menu.menuLongList
/** An action pinned under a long menu's rows, the search field's twin at the bottom (menu.css.ts `menuPinnedFooter`). */
export const pinnedMenuFooterClassName = menu.menuPinnedFooter

/**
 * The search field at the top of a long menu (a list of members, projects…): it stays put while the rows under it scroll.
 * Typed keys stay in the field (the menu's typeahead would take them). Escape / Tab close / leave the menu, and the arrows and
 * Enter go on to it: down from the field to the rows, Enter picks the highlighted one.
 */
const MENU_KEYS = new Set(['Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Enter'])

export function MenuSearch({ value, onChange, placeholder, noResults, empty, className, clearLabel }: Partial<Pick<MenuSearchState, 'noResults' | 'empty'>>
  & Pick<MenuSearchState, 'value' | 'onChange' | 'placeholder'> & {
  /** Adjusts the field's place (the recipe puts it across the full width of a menu's padded surface, at its top). */
  className?: string
  /** Names a key at the field's end that empties it, there while something is typed. The field keeps the focus. */
  clearLabel?: string
}) {
  const mobile = useMobileShell()
  return (<>
    <div className={cn('gg-menu-search', menu.menuSearch, className)}>
      <Search size={14} aria-hidden />
      <input
        // A menu focuses its first tabbable element as it opens; on a phone that would raise the keyboard over the rows.
        tabIndex={mobile ? -1 : undefined}
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => { if (!MENU_KEYS.has(event.key)) event.stopPropagation() }}
        placeholder={placeholder}
        aria-label={placeholder}
        className={menu.menuSearchInput}
      />
      {clearLabel && value && <IconButton size="sm" className="gg-menu-search-clear" aria-label={clearLabel} tabIndex={-1}
        onMouseDown={event => event.preventDefault()} onClick={() => onChange('')}><X /></IconButton>}
    </div>
    {empty && <div className={cn('gg-menu-note', menu.menuNote)}>{noResults}</div>}
  </>)
}

/**
 * The rows a MenuSearch leaves, and the search to hand to MenuSubmenu (none while the list is short). Only rows with a label
 * count and match: `labelOf` gives '' for a separator or a heading, and those go while a search is typed.
 */
export function useMenuSearch<T>(rows: readonly T[], labelOf: (row: T) => string) {
  const { t } = useTranslation('common')
  const words = { placeholder: t('menu.search'), noResults: t('menu.noResults') }
  const [value, onChange] = useState('')
  const needle = value.trim().toLowerCase()
  // It matches the labels the rows show, so the row count decides (@@@menu-long-list).
  const searchable = menuShowsSearch(rows.filter(row => labelOf(row)).length)
  const shown = searchable && needle ? rows.filter(row => labelOf(row).toLowerCase().includes(needle)) : rows
  return { search: searchable ? { value, onChange, ...words, empty: !shown.length } : undefined, shown }
}

type MenuSearchState = NonNullable<ReturnType<typeof useMenuSearch>['search']>

/** A row that opens a nested menu beside it (header ⋯ →「话题」); the nested popup uses the same surface and rows.
 * `search` puts a MenuSearch over the rows (a long list); the caller filters the children by its value. */
export function MenuSubmenu({ icon, label, 'data-testid': testId, popupStyle, popupClassName, wide, fitRows, onIntent, search, children }: {
  icon?: ReactNode
  label: ReactNode
  popupStyle?: CSSProperties
  popupClassName?: string
  wide?: boolean
  fitRows?: boolean
  onIntent?: () => void
  search?: MenuSearchState
  'data-testid'?: string
  children: ReactNode
}) {
  const portalContainer = useUiPortalContainer()
  const submenuPositionerStyle = useMenuLayerStyle()
  return (
    <MenuPrimitive.SubmenuRoot>
      <MenuPrimitive.SubmenuTrigger onPointerEnter={onIntent} onFocus={onIntent} className={cn('group/menu-item', menuItem, menu.menuSubmenuRow)} data-testid={testId}>
        {icon != null && <span className={menuItemIcon}>{icon}</span>}
        {isPlainLabel(label) ? <MenuTextLabel>{label}</MenuTextLabel> : <span className={menuItemLabel}>{label}</span>}
        <ChevronRight size={14} aria-hidden className={menu.menuRowChevron} />
      </MenuPrimitive.SubmenuTrigger>
      <MenuPrimitive.Portal container={portalContainer}>
        <MenuPrimitive.Positioner className="gg-menu-positioner" positionMethod="fixed" collisionPadding={8} style={submenuPositionerStyle}>
          <MenuPrimitive.Popup className={cn(wide ? wideSubmenuPopup : submenuPopup, fitRows && cn(fitRowsWidth, 'min-w-[200px]'), search && searchableMenuClassName, popupClassName)} data-occludes-browser-page style={popupStyle}>
            {search && <MenuSearch {...search} />}
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.SubmenuRoot>
  )
}

/**
 * 把低频的几行收进一行,悬浮后在旁边展开(owner 11-07)。只剩一行就留在原地:折一行省不了地方,只多一步。
 * 手机没有悬浮,窄屏也放不下第二层:照旧平铺。children 要直接是行 ——Fragment 或组件都只算一行。
 */
export function MenuFold({ icon, label, search, 'data-testid': testId, children }: {
  icon?: ReactNode
  label: ReactNode
  /** A long list's search (useMenuSearch): the fold stays one while it narrows the rows. */
  search?: MenuSearchState
  'data-testid'?: string
  children: ReactNode
}) {
  const mobile = useMobileShell()
  if (mobile || (!search && Children.toArray(children).length < 2)) return <>{children}</>
  return <MenuSubmenu icon={icon} label={label} search={search} data-testid={testId}>{children}</MenuSubmenu>
}

/**
 * A phone opens a nested list in the menu's own place (no room for a second layer beside it): this row on top goes back
 * up a level, and the menu stays open. One back row for every phone menu (ContentMenu's levels, the long-press message's 更多).
 */
export function MenuBackRow({ label, onBack, 'data-testid': testId }: { label: ReactNode; onBack: () => void; 'data-testid'?: string }) {
  useBackLayer(onBack, useMobileShell()) // above the menu's own layer: Android Back goes up a level, not out of the menu
  return <><MenuItem icon={<ChevronLeft size={16} />} closeOnClick={false} data-testid={testId} onClick={onBack}>{label}</MenuItem><MenuSeparator /></>
}

/**
 * 分组线只隔开**性质不同**的几组:点了就去做 / 去打开的动作、原地切换的开关、不可轻易撤回的(移除 / 卸载 / 退出)。
 * 同一性质的行之间不画线 —— 页头 ⋯ 的「搜索 / 文件 / 群信息与设置」都是「打开一样东西」,是一组(owner 11-09)。
 * 与会话页 dropdown-menu 的分隔线同一画法:贴满菜单宽度的一条细线。
 */
export function MenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="menu-separator"
      className={cn('gg-menu-separator', menu.menuSeparator, className)}
      {...props}
    />
  )
}

export function DropdownMenuRoot<Payload = unknown>({ onOpenChange, ...props }: MenuPrimitive.Root.Props<Payload>) {
  // 同 Menu:开着时安卓返回键先关它。受控看 `open`,非受控跟 onOpenChange。
  const actions = useRef<MenuPrimitive.Root.Actions>(null)
  const [uncontrolledOpen, setUncontrolledOpen] = useState(Boolean(props.defaultOpen))
  useBackLayer((props.open ?? uncontrolledOpen) ? () => actions.current?.close() : undefined)
  return (
    <MenuPrimitive.Root<Payload>
      data-slot="dropdown-menu"
      {...props}
      actionsRef={actions}
      onOpenChange={(open, details) => { setUncontrolledOpen(open); onOpenChange?.(open, details) }}
    />
  )
}

export function DropdownMenuTrigger<Payload = unknown>(props: MenuPrimitive.Trigger.Props<Payload>) {
  return <MenuPrimitive.Trigger<Payload> data-slot="dropdown-menu-trigger" {...props} />
}

type DropdownMenuContentProps = Omit<MenuPrimitive.Popup.Props, 'className' | 'style'> & {
  className?: string
  style?: CSSProperties
  side?: MenuPrimitive.Positioner.Props['side']
  align?: MenuPrimitive.Positioner.Props['align']
  sideOffset?: number
  alignOffset?: number
  anchor?: MenuPrimitive.Positioner.Props['anchor']
  zIndex?: number | string
  /** Renders a backdrop beneath the popup, as `Menu`'s; a press on it is an outside press. */
  backdropClassName?: string
  backdropRef?: Ref<HTMLDivElement>
  /** How far the popup stays from the window's edges; 0 for a drawer that lies on them. */
  collisionPadding?: number
  fitRows?: boolean
}

export function DropdownMenuContent({
  className,
  style,
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  alignOffset = 0,
  anchor,
  ref,
  zIndex: zIndexProp,
  backdropClassName,
  backdropRef,
  collisionPadding = 8,
  fitRows,
  ...props
}: DropdownMenuContentProps) {
  const portalContainer = useUiPortalContainer()
  const layerStyle = useMenuLayerStyle(zIndexProp)
  const scrimRef = useOverlayScrimRef(backdropRef)
  return (
    <MenuPrimitive.Portal container={portalContainer}>
      {backdropClassName && <MenuPrimitive.Backdrop ref={scrimRef} className={backdropClassName} style={layerStyle} />}
      <MenuPrimitive.Positioner
        className="gg-menu-positioner"
        positionMethod="fixed"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionPadding={collisionPadding}
        style={layerStyle}
      >
        <OpenLayer />
        <MenuPrimitive.Popup
          ref={useProbedRef('app-menu', ref)}
          className={cn(mainMenuPopup, fitRows && cn(fitRowsWidth, 'min-w-[240px]'), className)}
          data-slot="dropdown-menu-content"
          data-occludes-browser-page
          style={style}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

/** The label belongs inside its group. Base UI rejects an unattached group label. */
export function DropdownMenuGroup({ label, labelClassName, children, ...props }:
  MenuPrimitive.Group.Props & { label?: ReactNode; labelClassName?: string }) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props}>
    {label && <MenuPrimitive.GroupLabel data-slot="dropdown-menu-label" className={cn(menu.menuGroupLabel, labelClassName)}>{label}</MenuPrimitive.GroupLabel>}
    {children}
  </MenuPrimitive.Group>
}

const dropdownRow = 'group/dropdown-menu-item data-[variant=destructive]:text-[var(--menu-danger)]'

export function DropdownMenuItem({ className, inset, variant = 'default', style, title, children, ...props }:
  MenuPrimitive.Item.Props & { inset?: boolean; variant?: 'default' | 'destructive' }) {
  return <MenuPrimitive.Item data-slot="dropdown-menu-item" data-inset={inset} data-variant={variant}
    className={cn(menuItem, menuInset, dropdownRow, className)} style={style} {...props}>{menuInlineLabel(children, title)}</MenuPrimitive.Item>
}

export function DropdownMenuSub(props: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />
}

export function DropdownMenuSubTrigger({ className, inset, children, style, title, ...props }: MenuPrimitive.SubmenuTrigger.Props & { inset?: boolean }) {
  return <MenuPrimitive.SubmenuTrigger data-slot="dropdown-menu-sub-trigger" data-inset={inset}
    className={cn(menuItem, menuInset, menu.menuSubmenuRow, className)} style={style} {...props}>
    {menuInlineLabel(children, title)}<ChevronRight size={14} aria-hidden className={cn('ml-auto', menu.menuRowChevron)} />
  </MenuPrimitive.SubmenuTrigger>
}

export function DropdownMenuSubContent({ alignOffset = -3, side = 'right', sideOffset = 0, className, ...props }: ComponentProps<typeof DropdownMenuContent>) {
  return <DropdownMenuContent data-slot="dropdown-menu-sub-content" alignOffset={alignOffset} side={side} sideOffset={sideOffset} className={cn(submenuWidth, className)} {...props} />
}

const menuChoiceRow = cn(menuItem, menuInset, 'data-checked:bg-[var(--selected)]')
const menuChoiceTick = <Check size={16} aria-hidden className={cn('ml-auto', menu.menuRowCheck)} />

export function DropdownMenuCheckboxItem({ className, children, inset, style, title, ...props }: MenuPrimitive.CheckboxItem.Props & { inset?: boolean }) {
  return <MenuPrimitive.CheckboxItem data-slot="dropdown-menu-checkbox-item" data-inset={inset}
    className={cn(menuChoiceRow, className)} style={style} {...props}>
    {menuInlineLabel(children, title)}<MenuPrimitive.CheckboxItemIndicator render={menuChoiceTick} />
  </MenuPrimitive.CheckboxItem>
}

export function DropdownMenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

export function DropdownMenuRadioItem({ className, children, inset, closeOnClick = true, style, title, ...props }: MenuPrimitive.RadioItem.Props & { inset?: boolean }) {
  return <MenuPrimitive.RadioItem data-slot="dropdown-menu-radio-item" data-inset={inset} closeOnClick={closeOnClick}
    className={cn(menuChoiceRow, className)} style={style} {...props}>
    {menuInlineLabel(children, title)}<MenuPrimitive.RadioItemIndicator render={menuChoiceTick} />
  </MenuPrimitive.RadioItem>
}

export function DropdownMenuSeparator(props: MenuPrimitive.Separator.Props) {
  return <MenuSeparator data-slot="dropdown-menu-separator" {...props} />
}

/**
 * A menu opened FROM A BUTTON. The button is the menu's Trigger, so Base UI owns the whole open/close cycle: pressing the
 * button again closes it, a press outside closes it, Esc closes it and focus returns to the button.
 * ❌ A button whose onClick sets "open" next to a menu that doesn't know it: the menu reads the button's pointerdown as an
 * outside press and closes, then the click opens it again (member-row ⋯ "only ever opens", owner 11-09).
 * Rows of a list share one menu through `createHandle()`: each row's ⋯ is a `Trigger handle={h} payload={row}`, the one
 * `Root handle={h}` renders `({ payload }) => …`; another row's ⋯ moves the menu there.
 */
export const DropdownMenu = {
  Root: DropdownMenuRoot,
  Trigger: DropdownMenuTrigger,
  createHandle: MenuPrimitive.createHandle,
  Content: DropdownMenuContent,
  Item: MenuPrimitive.Item,
  /** 单选的一组(模式按钮 #7167):行照样用 `menuRowClassName`,选中那行由 `data-checked` 着色。 */
  RadioGroup: MenuPrimitive.RadioGroup,
  RadioItem: MenuPrimitive.RadioItem,
}

function ContextMenuRoot({ onOpenChange, ...props }: ContextMenuPrimitive.Root.Props) {
  // Same as DropdownMenuRoot: while open, Android back closes it first.
  const actions = useRef<ContextMenuPrimitive.Root.Actions>(null)
  const [uncontrolledOpen, setUncontrolledOpen] = useState(Boolean(props.defaultOpen))
  useBackLayer((props.open ?? uncontrolledOpen) ? () => actions.current?.close() : undefined)
  return (
    <ContextMenuPrimitive.Root
      {...props}
      actionsRef={actions}
      onOpenChange={(open, details) => { setUncontrolledOpen(open); onOpenChange?.(open, details) }}
    />
  )
}

function ContextMenuTrigger({ className, ...props }: ContextMenuPrimitive.Trigger.Props) {
  // A long press must open the menu, not start a text selection.
  return <ContextMenuPrimitive.Trigger className={typeof className === 'function' ? className : cn('select-none', className)} {...props} />
}

/**
 * Right click / long press on an area (a list row): the same surface and rows as `Menu`, anchored at the pointer.
 * Rows are `MenuItem` / `MenuSeparator` / `MenuSubmenu`. ❌ A second menu look for lists.
 */
export const ContextMenu = {
  Root: ContextMenuRoot,
  Trigger: ContextMenuTrigger,
  Content: ContextMenuContent,
}

function ContextMenuContent(props: DropdownMenuContentProps) {
  return <DropdownMenuContent sideOffset={0} {...props} />
}
