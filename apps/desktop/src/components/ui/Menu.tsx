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
import { Children, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/cn'
import { Check, ChevronRight, Search } from '@/lib/icons'
import * as menu from '@gugu/session-ui/styles/recipes/menu'
import { useBackLayer } from './sheetStack'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useUiPortalContainer, useUiPopupZIndex, OpenLayer, menuShowsSearch } from '@gugu/session-ui/react/primitives'
import { useProbedRef } from '@/lib/overlayOcclusion'

// @@@menu-variants - The look of a menu is one recipe, shared with the composer's menus in session-ui (@@@one-menu-look):
// surface, row, icon slot, trailing check, separator, search field. The `gg-menu*` class names stay as stable anchors
// (Sidebar.css targets `.gg-sidebar-profile-actions .gg-menu-item-icon > svg`); they carry no style.
const menuPopup = cn('gg-menu', menu.menuSurface)
// Unfiltered action lists fit their content. A surface with its own search input keeps the preferred width
// as the results change, still clamped by Base UI. A portaled submenu's search does not resize its parent.
const fitMenuPopup = cn(menuPopup,
  '[--gg-menu-max-width:280px] w-max has-[>.gg-menu-search]:w-[var(--gg-menu-max-width)]',
  'min-w-[min(160px,var(--available-width,calc(100vw-16px)))] max-w-[min(var(--gg-menu-max-width),var(--available-width,calc(100vw-16px)))]')
const menuItem = cn('gg-menu-item', menu.menuRow)
const menuItemIcon = cn('gg-menu-item-icon', menu.menuRowIcon)
const menuItemLabel = cn('gg-menu-item-label', menu.menuRowLabel)

/** Measure the rendered label, not the string length; an explicit title (including empty) always wins. */
function useOverflowTitle(text?: string) {
  const ref = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const label = ref.current
    if (!label || !text) return
    const measure = () => setClipped(label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(label)
    return () => observer.disconnect()
  }, [text])
  return [ref, clipped ? text : undefined] as const
}

function MenuTextLabel({ text, implicitTitle }: { text: string; implicitTitle: boolean }) {
  const [ref, title] = useOverflowTitle(implicitTitle ? text : undefined)
  return <span ref={ref} className={cn(menuItemLabel, 'truncate')} title={title}>{text}</span>
}

function menuText(children: ReactNode, explicitTitle?: string) {
  return Children.map(children, child => typeof child === 'string' && child.trim()
    ? <MenuTextLabel text={child} implicitTitle={explicitTitle === undefined} /> : child)
}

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
const menuInset = 'data-[inset=true]:[padding-inline-start:2rem]'

export function useMenuLayerStyle(override?: number | string) {
  const inherited = useUiPopupZIndex('var(--z-menu)')
  return { zIndex: override ?? inherited }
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
  backdropClassName,
}: MenuProps) {
  const portalContainer = useUiPortalContainer()
  const layerStyle = useMenuLayerStyle(zIndexProp)
  const probe = useProbedRef<HTMLDivElement>('app-menu')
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
        {backdropClassName && <MenuPrimitive.Backdrop className={backdropClassName} />}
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
            className={popupClassName ?? fitMenuPopup}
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

interface MenuItemProps {
  /** 20px icon slot (e.g. a Solar icon from `@/lib/icons`). */
  icon?: ReactNode
  danger?: boolean
  disabled?: boolean
  /** Native tooltip for a real action or its current availability. */
  title?: string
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
   * 这一格只是文字,不注册任何按键。
   */
  shortcut?: string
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

export function MenuItem({ icon, danger, disabled, title, className, style, 'data-testid': testId, render, nativeButton, shortcut, mark, closeOnClick, checked, submenu, onClick, children }: MenuItemProps) {
  const [labelRef, overflowTitle] = useOverflowTitle(title === undefined && typeof children === 'string' ? children : undefined)
  return (
    <MenuPrimitive.Item
      {...(checked === undefined ? {} : { role: 'menuitemradio', 'aria-checked': checked })}
      className={cn('group/menu-item', menuItem, className)}
      style={style}
      data-variant={danger ? 'danger' : 'default'}
      data-testid={testId}
      disabled={disabled}
      title={title === undefined ? overflowTitle : title}
      render={render}
      nativeButton={nativeButton}
      closeOnClick={closeOnClick}
      onClick={onClick}
    >
      {icon != null && <span className={menuItemIcon}>{icon}</span>}
      <span ref={labelRef} className={cn(menuItemLabel, typeof children === 'string' && 'truncate')}>{children}</span>
      {shortcut != null && (
        <span className={cn('gg-menu-item-shortcut ms-6', menu.menuRowTrailing)} aria-hidden="true">
          {shortcut}
        </span>
      )}
      {mark != null && <span className={menu.menuRowTrailing}>{mark}</span>}
      {checked && <Check size={16} aria-hidden className={menu.menuRowCheck} />}
      {submenu && <ChevronRight size={14} aria-hidden className={menu.menuRowChevron} />}
    </MenuPrimitive.Item>
  )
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

export function MenuSearch({ value, onChange, placeholder, noResults, empty, className }: Partial<Pick<MenuSearchState, 'noResults' | 'empty'>>
  & Pick<MenuSearchState, 'value' | 'onChange' | 'placeholder'> & {
  /** Adjusts the field's place (the recipe puts it across the full width of a menu's padded surface, at its top). */
  className?: string
}) {
  return (<>
    <div className={cn('gg-menu-search', menu.menuSearch, className)}>
      <Search size={14} aria-hidden />
      <input
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => { if (!MENU_KEYS.has(event.key)) event.stopPropagation() }}
        placeholder={placeholder}
        aria-label={placeholder}
        className={menu.menuSearchInput}
      />
    </div>
    {empty && <div className={menu.menuNote}>{noResults}</div>}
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
export function MenuSubmenu({ icon, label, 'data-testid': testId, popupStyle, popupClassName, search, children }: {
  icon?: ReactNode
  label: ReactNode
  popupStyle?: CSSProperties
  popupClassName?: string
  search?: MenuSearchState
  'data-testid'?: string
  children: ReactNode
}) {
  const portalContainer = useUiPortalContainer()
  const submenuPositionerStyle = useMenuLayerStyle()
  return (
    <MenuPrimitive.SubmenuRoot>
      <MenuPrimitive.SubmenuTrigger className={cn('group/menu-item', menuItem, menu.menuSubmenuRow)} data-testid={testId}>
        {icon != null && <span className={menuItemIcon}>{icon}</span>}
        {typeof label === 'string' ? <MenuTextLabel text={label} implicitTitle /> : <span className={menuItemLabel}>{label}</span>}
        <ChevronRight size={14} aria-hidden className={menu.menuRowChevron} />
      </MenuPrimitive.SubmenuTrigger>
      <MenuPrimitive.Portal container={portalContainer}>
        <MenuPrimitive.Positioner className="gg-menu-positioner" positionMethod="fixed" collisionPadding={8} style={submenuPositionerStyle}>
          <MenuPrimitive.Popup className={cn(fitMenuPopup, search && searchableMenuClassName, popupClassName)} data-occludes-browser-page style={popupStyle}>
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
  ...props
}: DropdownMenuContentProps) {
  const portalContainer = useUiPortalContainer()
  const layerStyle = useMenuLayerStyle(zIndexProp)
  return (
    <MenuPrimitive.Portal container={portalContainer}>
      <MenuPrimitive.Positioner
        className="gg-menu-positioner"
        positionMethod="fixed"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionPadding={8}
        style={layerStyle}
      >
        <OpenLayer />
        <MenuPrimitive.Popup
          ref={useProbedRef('app-menu', ref)}
          className={cn(fitMenuPopup, className)}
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

export function DropdownMenuItem({ className, children, inset, variant = 'default', style, ...props }:
  MenuPrimitive.Item.Props & { inset?: boolean; variant?: 'default' | 'destructive' }) {
  return <MenuPrimitive.Item data-slot="dropdown-menu-item" data-inset={inset} data-variant={variant}
    className={cn(menuItem, menuInset, dropdownRow, className)} style={style} {...props}>{menuText(children, props.title)}</MenuPrimitive.Item>
}

export function DropdownMenuSub(props: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />
}

export function DropdownMenuSubTrigger({ className, inset, children, style, ...props }: MenuPrimitive.SubmenuTrigger.Props & { inset?: boolean }) {
  return <MenuPrimitive.SubmenuTrigger data-slot="dropdown-menu-sub-trigger" data-inset={inset}
    className={cn(menuItem, menuInset, menu.menuSubmenuRow, className)} style={style} {...props}>
    {menuText(children, props.title)}<ChevronRight size={14} aria-hidden className={cn('ml-auto', menu.menuRowChevron)} />
  </MenuPrimitive.SubmenuTrigger>
}

export function DropdownMenuSubContent({ alignOffset = -3, side = 'right', sideOffset = 0, ...props }: ComponentProps<typeof DropdownMenuContent>) {
  return <DropdownMenuContent data-slot="dropdown-menu-sub-content" alignOffset={alignOffset} side={side} sideOffset={sideOffset} {...props} />
}

const menuChoiceRow = cn(menuItem, menuInset, 'data-checked:bg-[var(--selected)]')
const menuChoiceTick = <Check size={16} aria-hidden className={cn('ml-auto', menu.menuRowCheck)} />

export function DropdownMenuCheckboxItem({ className, children, inset, style, ...props }: MenuPrimitive.CheckboxItem.Props & { inset?: boolean }) {
  return <MenuPrimitive.CheckboxItem data-slot="dropdown-menu-checkbox-item" data-inset={inset}
    className={cn(menuChoiceRow, className)} style={style} {...props}>
    {menuText(children, props.title)}<MenuPrimitive.CheckboxItemIndicator render={menuChoiceTick} />
  </MenuPrimitive.CheckboxItem>
}

export function DropdownMenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

export function DropdownMenuRadioItem({ className, children, inset, closeOnClick = true, style, ...props }: MenuPrimitive.RadioItem.Props & { inset?: boolean }) {
  return <MenuPrimitive.RadioItem data-slot="dropdown-menu-radio-item" data-inset={inset} closeOnClick={closeOnClick}
    className={cn(menuChoiceRow, className)} style={style} {...props}>
    {menuText(children, props.title)}<MenuPrimitive.RadioItemIndicator render={menuChoiceTick} />
  </MenuPrimitive.RadioItem>
}

export function DropdownMenuSeparator(props: MenuPrimitive.Separator.Props) {
  return <MenuSeparator data-slot="dropdown-menu-separator" {...props} />
}

export function DropdownMenuShortcut({ className, ...props }: ComponentProps<'span'>) {
  return <span data-slot="dropdown-menu-shortcut" className={cn(menu.menuRowTrailing, className)} {...props} />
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
