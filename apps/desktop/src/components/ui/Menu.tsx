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
import { Children, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { cn } from '@/lib/cn'
import { Check, ChevronRight, Search } from '@/lib/icons'
import { popupMotion } from './variants'
import { useBackLayer } from './sheetStack'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useUiPortalContainer, useUiPopupZIndex, OpenLayer } from '@gugu/session-ui/react/primitives'
import { useProbedRef } from '@/lib/overlayOcclusion'

// @@@menu-variants - 菜单样式的唯一真相。`gg-menu*` 类名保留但不再承载样式:
// Sidebar.css 的 `.gg-sidebar-profile-actions .gg-menu-item-icon > svg` 按这些名字定位,
// 它们是稳定的语义锚点。
const menuPositioner = 'outline-none'

const menuPopup = cn(
  // @@@menu-height - 菜单最多撑到窗口里放得下的高度(Base UI 在 positioner 上给的 --available-height),多出来的在弹层里滚;
  // ❌ 一长列拖出窗口底边(owner 11-10:群文件「上传者」几十个成员)。
  'gg-menu box-border max-h-[var(--available-height)] overflow-x-hidden overflow-y-auto outline-none',
  // @@@float-one-edge (Refs #6104) — 浮层只画**一层抬起**,❌ 不再叠一圈描边。
  // design.md:「Do not stack a border, a ring, and a shadow on one edge.」
  // 原配方是 `border border-[var(--menu-border)]` + `shadow-[var(--shadow-lift)]`,两者共边。
  'rounded-[var(--radius-surface)]',
  'bg-[var(--menu-bg)] text-[var(--menu-fg)] shadow-[var(--shadow-lift)]',
  popupMotion,
)

// @@@menu-spacing - 菜单是可重复操作的控件组，弹层与每行都必须留出稳定的内容安全区。
// Inline padding keeps the spacing alive under the renderer's global reset without exempting the
// entire menu-item subtree from the reset.
// (这里刻意不写那个标签的字面量:scripts/checks/check-ui-visual-spec.mts 连注释一起数 rawButtons。)
// ⚠️ `w-full` 与 `text-left` 不能省:行可以经 `render` 换成原生按钮元素(头栏 ⋯ 菜单的「群公告 / 设置」),
// 而按钮 ① 即使 display:flex,宽度 auto 也按内容收缩(HTML 规范给 button 的 fit-content),不像 div 那样撑满 ⇒
// 可点范围与高亮只剩「图标 + 两个字」那一截,行右边大半截点了没反应(owner 2026-09-27 真机);
// ② 默认 text-align:center —— 撑满之后 flex-1 的文字格就把字摆到正中。
const menuItem = cn(
  // 手机(<720,与 ui/Button 同一条断点)行高到触控档,和手机上别的菜单一样高。
  'gg-menu-item box-border flex w-full min-h-9 max-[719px]:min-h-[var(--control-h-touch)] items-center gap-2 text-left outline-none',
  'rounded-[var(--radius-control)] text-[length:var(--font-body)] leading-[var(--line-height-base)]',
  'cursor-pointer select-none text-[var(--menu-fg)]',
  'transition-colors duration-[var(--dur-fast)] ease-out motion-reduce:transition-none',
  'data-[highlighted]:bg-[var(--menu-item-hover)]',
  '[&[data-pressed]:not([data-disabled])]:scale-[0.99]',
  'data-[variant=danger]:text-[var(--menu-danger)]',
  'data-[disabled]:cursor-default data-[disabled]:text-[var(--menu-icon)]',
)

const menuItemIcon = cn(
  'gg-menu-item-icon flex h-5 w-5 flex-[0_0_20px] items-center justify-center',
  'text-[var(--menu-icon)] [&>svg]:h-5 [&>svg]:w-5',
  'group-data-[variant=danger]/menu-item:text-[var(--menu-danger)]',
)

const menuItemLabel = 'gg-menu-item-label min-w-0 flex-1'

/**
 * 给自己画列表框的地方(输入框下面的下拉建议,role=listbox)复用菜单的外观:同一张浮层、同一种行,
 * 行的高亮同样挂 `data-highlighted`。❌ 另起一套下拉样式。
 * 浮层要 portal 出去(同菜单),❌ 画在面板里 —— 面板里后画的兄弟会盖在它上面、滚动容器会裁它。
 * 列表自己画的那一层(`<ul>` 与行)用 `p-1` / `px-[10px] py-[6px]`,与下面 Menu / MenuItem 的内联间距逐值相同。
 */
export const menuSurfaceClassName = menuPopup
export const menuRowClassName = menuItem
export const menuRowLabelClassName = menuItemLabel
const menuSurfacePadding = 'var(--gg-menu-padding, 4px)'
const menuRowPadding = 'var(--gg-menu-item-padding, 6px 10px)'
export const menuOptionClassName = cn(menuItem, '[padding:var(--gg-menu-item-padding,6px_10px)]')
const menuInset = 'data-[inset=true]:[padding-inline-start:2rem]'

export function useMenuLayerStyle(override?: number | string) {
  const inherited = useUiPopupZIndex('var(--z-menu)')
  return { zIndex: override ?? inherited }
}

/** A row the size of a menu item that is not one: a placeholder while the items are not known, or why they are not. */
export function MenuRow({ children }: { children: ReactNode }) {
  return <div className="flex w-full min-h-9 items-center [padding:var(--gg-menu-item-padding,6px_10px)]">{children}</div>
}

/** A pointer coordinate (context menu) or the element the menu was opened from. */
type MenuAnchorProps =
  | { /** Pointer x of a context-menu gesture. */ x: number; /** Pointer y. */ y: number; anchor?: never }
  | { /** The long-pressed / right-clicked row (or its ref); Base UI keeps the menu attached to it. Never a button: that is a `DropdownMenu.Trigger`. */ anchor: Element | RefObject<Element | null>; x?: never; y?: never }

type MenuProps = MenuAnchorProps & {
  minWidth?: number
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
  minWidth = 160,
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
          className={cn('gg-menu-positioner', menuPositioner)}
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
            className={popupClassName ?? menuPopup}
            data-occludes-browser-page
            aria-label={ariaLabel}
            style={popupClassName ? style : { minWidth: Math.max(minWidth, 0), padding: menuSurfacePadding, ...style }}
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

export function MenuItem({ icon, danger, disabled, title, className, style, 'data-testid': testId, render, nativeButton, shortcut, closeOnClick, checked, submenu, onClick, children }: MenuItemProps) {
  return (
    <MenuPrimitive.Item
      {...(checked === undefined ? {} : { role: 'menuitemradio', 'aria-checked': checked })}
      className={cn('group/menu-item', menuItem, className)}
      style={{ padding: menuRowPadding, ...style }}
      data-variant={danger ? 'danger' : 'default'}
      data-testid={testId}
      disabled={disabled}
      title={title}
      render={render}
      nativeButton={nativeButton}
      closeOnClick={closeOnClick}
      onClick={onClick}
    >
      {icon != null && <span className={menuItemIcon}>{icon}</span>}
      <span className={menuItemLabel}>{children}</span>
      {shortcut != null && (
        <span
          className="gg-menu-item-shortcut ms-6 shrink-0 text-[length:var(--font-caption)] text-[var(--menu-icon)]"
          aria-hidden="true"
        >
          {shortcut}
        </span>
      )}
      {checked && <Check size={16} aria-hidden className="shrink-0 text-[var(--menu-fg)]" />}
      {submenu && <ChevronRight size={14} aria-hidden className="shrink-0 text-[var(--menu-icon)]" />}
    </MenuPrimitive.Item>
  )
}

const submenuRowStyle: CSSProperties = { padding: menuRowPadding }
// 子菜单与父菜单同一个高度上限(@@@menu-height):群页头 ⋯ →「话题」话题一多就一直往下撑出窗口(owner 10-28)。
const submenuPopupStyle: CSSProperties = { minWidth: 160, maxWidth: 320, padding: menuSurfacePadding }
// A searchable list stops at about ten rows even in a tall window: the field finds the rest.
const searchableSubmenuPopupStyle: CSSProperties = { width: 260, maxHeight: 'min(var(--available-height), 420px)' }

/**
 * The search field at the top of a long menu (a list of members, projects…): it stays put while the rows under it scroll.
 * Typed keys stay in the field (the menu's typeahead would take them). Escape / Tab close / leave the menu, and the arrows and
 * Enter go on to it: down from the field to the rows, Enter picks the highlighted one.
 */
const MENU_KEYS = new Set(['Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Enter'])

export function MenuSearch({ value, onChange, placeholder, noResults, empty, className }: Partial<Pick<MenuSearchState, 'noResults' | 'empty'>>
  & Pick<MenuSearchState, 'value' | 'onChange' | 'placeholder'> & {
  /** Default: across the full width of a menu's 4px-padded surface. A surface without padding passes its own margins. */
  className?: string
}) {
  return (<>
    <div className={cn('gg-menu-search sticky z-[1] flex items-center gap-2 border-b border-[var(--border)] bg-inherit px-3 py-2', className ?? 'top-[-4px] -mx-1 -mt-1 mb-1')}>
      <Search size={14} aria-hidden className="shrink-0 text-[var(--menu-icon)]" />
      <input
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => { if (!MENU_KEYS.has(event.key)) event.stopPropagation() }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-w-0 flex-1 bg-transparent text-[length:var(--font-body)] text-inherit outline-none placeholder:text-[var(--menu-icon)]"
      />
    </div>
    {empty && <div className="text-[length:var(--font-body)] text-[var(--menu-icon)]" style={submenuRowStyle}>{noResults}</div>}
  </>)
}

/** A list of more choices than this gets a MenuSearch over it. */
const MENU_SEARCH_FROM = 10

/**
 * The rows a MenuSearch leaves, and the search to hand to MenuSubmenu (none while the list is short). Only rows with a label
 * count and match: `labelOf` gives '' for a separator or a heading, and those go while a search is typed.
 */
export function useMenuSearch<T>(rows: readonly T[], labelOf: (row: T) => string, words: { placeholder: string; noResults: string }) {
  const [value, onChange] = useState('')
  const needle = value.trim().toLowerCase()
  const searchable = rows.filter(row => labelOf(row)).length > MENU_SEARCH_FROM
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
  const style = { ...submenuPopupStyle, ...(search ? searchableSubmenuPopupStyle : null), ...popupStyle }
  const portalContainer = useUiPortalContainer()
  const submenuPositionerStyle = useMenuLayerStyle()
  return (
    <MenuPrimitive.SubmenuRoot>
      <MenuPrimitive.SubmenuTrigger className={cn('group/menu-item', menuItem)} style={submenuRowStyle} data-testid={testId}>
        {icon != null && <span className={menuItemIcon}>{icon}</span>}
        <span className={menuItemLabel}>{label}</span>
        <ChevronRight size={14} aria-hidden className="shrink-0 text-[var(--menu-icon)]" />
      </MenuPrimitive.SubmenuTrigger>
      <MenuPrimitive.Portal container={portalContainer}>
        <MenuPrimitive.Positioner className="gg-menu-positioner" positionMethod="fixed" collisionPadding={8} style={submenuPositionerStyle}>
          <MenuPrimitive.Popup className={cn(menuPopup, popupClassName)} data-occludes-browser-page style={style}>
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
      className={cn('gg-menu-separator -mx-1 my-1 h-px bg-[var(--border)]', className)}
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
          className={cn(menuPopup, className)}
          data-slot="dropdown-menu-content"
          data-occludes-browser-page
          style={{ padding: menuSurfacePadding, ...style }}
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
    {label && <MenuPrimitive.GroupLabel data-slot="dropdown-menu-label" className={cn('px-2 py-1 text-[length:var(--font-caption)] text-[var(--menu-icon)]', labelClassName)}>{label}</MenuPrimitive.GroupLabel>}
    {children}
  </MenuPrimitive.Group>
}

const dropdownRow = 'group/dropdown-menu-item data-[variant=destructive]:text-[var(--menu-danger)]'

export function DropdownMenuItem({ className, inset, variant = 'default', style, ...props }:
  MenuPrimitive.Item.Props & { inset?: boolean; variant?: 'default' | 'destructive' }) {
  return <MenuPrimitive.Item data-slot="dropdown-menu-item" data-inset={inset} data-variant={variant}
    className={cn(menuOptionClassName, menuInset, dropdownRow, className)} style={style} {...props} />
}

export function DropdownMenuSub(props: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />
}

export function DropdownMenuSubTrigger({ className, inset, children, style, ...props }: MenuPrimitive.SubmenuTrigger.Props & { inset?: boolean }) {
  return <MenuPrimitive.SubmenuTrigger data-slot="dropdown-menu-sub-trigger" data-inset={inset}
    className={cn(menuOptionClassName, menuInset, 'data-popup-open:bg-[var(--menu-item-hover)]', className)} style={style} {...props}>
    {children}<ChevronRight size={14} aria-hidden className="ml-auto shrink-0 text-[var(--menu-icon)]" />
  </MenuPrimitive.SubmenuTrigger>
}

export function DropdownMenuSubContent({ alignOffset = -3, side = 'right', sideOffset = 0, className, ...props }: ComponentProps<typeof DropdownMenuContent>) {
  return <DropdownMenuContent data-slot="dropdown-menu-sub-content" alignOffset={alignOffset} side={side} sideOffset={sideOffset} className={cn('w-auto min-w-24', className)} {...props} />
}

const menuChoiceRow = cn(menuOptionClassName, menuInset, 'data-checked:bg-[var(--selected)]')
const menuChoiceTick = <Check size={16} aria-hidden className="ml-auto shrink-0 text-[var(--menu-fg)]" />

export function DropdownMenuCheckboxItem({ className, children, inset, style, ...props }: MenuPrimitive.CheckboxItem.Props & { inset?: boolean }) {
  return <MenuPrimitive.CheckboxItem data-slot="dropdown-menu-checkbox-item" data-inset={inset}
    className={cn(menuChoiceRow, className)} style={style} {...props}>
    {children}<MenuPrimitive.CheckboxItemIndicator render={menuChoiceTick} />
  </MenuPrimitive.CheckboxItem>
}

export function DropdownMenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

export function DropdownMenuRadioItem({ className, children, inset, closeOnClick = true, style, ...props }: MenuPrimitive.RadioItem.Props & { inset?: boolean }) {
  return <MenuPrimitive.RadioItem data-slot="dropdown-menu-radio-item" data-inset={inset} closeOnClick={closeOnClick}
    className={cn(menuChoiceRow, className)} style={style} {...props}>
    {children}<MenuPrimitive.RadioItemIndicator render={menuChoiceTick} />
  </MenuPrimitive.RadioItem>
}

export function DropdownMenuSeparator(props: MenuPrimitive.Separator.Props) {
  return <MenuSeparator data-slot="dropdown-menu-separator" {...props} />
}

export function DropdownMenuShortcut({ className, ...props }: ComponentProps<'span'>) {
  return <span data-slot="dropdown-menu-shortcut" className={cn('ml-auto shrink-0 text-[length:var(--font-caption)] text-[var(--menu-icon)]', className)} {...props} />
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
