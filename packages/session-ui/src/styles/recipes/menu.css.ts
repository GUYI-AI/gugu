/**
 * @@@one-menu-look - The one look of every menu in the app: the host's menus (apps/desktop `components/ui/Menu.tsx`)
 * and this package's (the composer's model, agent, permission and @ lists, the queued prompt ⋯, the split button).
 * ❌ A second surface, row, tick or search field next to these: two looks is how the composer's menus drifted
 * from the rest (UI-154).
 *
 * Every rule is in the `recipes` layer (order declared in apps/desktop `styles/tokens.css`): above the reset that
 * zeroes padding, below Tailwind utilities, so a caller's `className` still adjusts one menu.
 * Colours are the host's menu tokens (`--menu-*`), defined for both themes in apps/desktop `styles/tokens.css`.
 */
import { globalStyle, style, type StyleRule } from '@vanilla-extract/css';
import '../layers.css';

const inRecipes = (rule: StyleRule) => ({ '@layer': { recipes: rule } });

/** The floating surface: as tall as the window lets it be, the rest scrolls inside (owner 11-10). One lift, no border. */
const surfaceLook = {
  boxSizing: 'border-box',
  maxHeight: 'var(--available-height)',
  overflowX: 'hidden',
  overflowY: 'auto',
  outline: 'none',
  padding: 'var(--gg-menu-padding, 4px)',
  borderRadius: 'var(--radius-surface)',
  backgroundColor: 'var(--menu-bg)',
  color: 'var(--menu-fg)',
  boxShadow: 'var(--shadow-lift)',
} satisfies StyleRule;

export const menuSurface = style(inRecipes({
  ...surfaceLook,
  transformOrigin: 'var(--transform-origin)',
  transitionProperty: 'opacity, transform, translate, scale, rotate',
  transitionDuration: 'var(--dur-fast)',
  transitionTimingFunction: 'var(--ease)',
  selectors: {
    '&[data-starting-style], &[data-ending-style]': { opacity: 0, scale: '0.96' },
  },
  '@media': {
    '(prefers-reduced-motion: reduce)': {
      transition: 'none',
      selectors: { '&[data-starting-style], &[data-ending-style]': { scale: '1' } },
    },
  },
}));

/**
 * @@@menu-long-list - A menu that scrolls stops at 420px even in a tall window: the half row the cap cuts tells there is
 * more below. When it gets a search field is `menuShowsSearch` (react/primitives/menu-search-rule.ts).
 * Goes on the popup of a menu that can be long (after `menuSurface`, so this cap wins).
 */
export const menuLongList = style(inRecipes({ maxHeight: 'min(var(--available-height), 420px)' }));

/**
 * The same look over a Popover or HoverCard of this package (the model card's thinking / context lists): their own
 * surface is unlayered and loads in no fixed order against this file, so this one wins by specificity, not by order.
 * The popover keeps its own entry motion.
 */
export const menuSurfaceOnPopover = style({ selectors: { '&&': { ...surfaceLook, gap: 0 } } });

/**
 * A row. Full width and left-aligned even when it is a native button (a button shrinks to its content and centres it).
 * A phone row is touch height. The highlight is `data-highlighted` (Base UI); a row never draws a focus ring.
 */
export const menuRow = style(inRecipes({
  boxSizing: 'border-box',
  display: 'flex',
  width: '100%',
  minHeight: 36,
  alignItems: 'center',
  gap: 8,
  padding: 'var(--gg-menu-item-padding, 8px 12px)',
  textAlign: 'left',
  outline: 'none',
  borderRadius: 'var(--radius-control)',
  fontSize: 'var(--font-body)',
  lineHeight: 'var(--line-height-base)',
  cursor: 'pointer',
  userSelect: 'none',
  color: 'var(--menu-fg)',
  transition: 'background-color var(--dur-fast) ease-out, color var(--dur-fast) ease-out, scale var(--dur-fast) ease-out',
  selectors: {
    '&[data-highlighted]': { backgroundColor: 'var(--menu-item-hover)' },
    '&[data-pressed]:not([data-disabled])': { scale: '0.99' },
    '&[data-variant="danger"]': { color: 'var(--menu-danger)' },
    '&[data-disabled]': { cursor: 'default', color: 'var(--menu-icon)' },
  },
  '@media': {
    '(max-width: 719px)': { minHeight: 'var(--control-h-touch)' },
    '(prefers-reduced-motion: reduce)': { transition: 'none' },
  },
}));

/**
 * A row that is a plain button, not a Base UI item (the rows of a list this package draws itself): the pointer and the
 * keyboard highlight it the way `data-highlighted` does a Base UI row.
 */
export const menuButtonRow = style(inRecipes({
  selectors: {
    '&:hover:not(:disabled), &:focus-visible:not([data-pointer-focus])': { backgroundColor: 'var(--menu-item-hover)' },
    '&:disabled': { cursor: 'default', color: 'var(--menu-icon)' },
  },
}));

/** The 20px icon slot at a row's start. Within one list icons are all or none: a row without one keeps the slot. */
export const menuRowIcon = style(inRecipes({
  display: 'flex',
  width: 20,
  height: 20,
  flex: '0 0 20px',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--menu-icon)',
}));
globalStyle(`${menuRowIcon} > svg`, inRecipes({ width: 20, height: 20 }));
// A disabled row's icon fades too: a model's coloured logo would otherwise keep the row as loud as the rows that can be picked.
globalStyle(`${menuRow}[data-disabled] ${menuRowIcon}, ${menuRow}:disabled ${menuRowIcon}`, inRecipes({ opacity: 0.5 }));
globalStyle(`${menuRow}[data-variant="danger"] ${menuRowIcon}`, inRecipes({ color: 'var(--menu-danger)' }));

/**
 * A product's logo in the icon slot (an agent, a model): 16px in the 20px slot (a logo sized to fill its box gets 16),
 * in its own colours; a one-colour logo takes the text colour, not the muted icon colour. Only a disabled row's logo
 * fades (the rule above).
 */
export const menuRowLogo = style(inRecipes({ boxSizing: 'border-box', padding: 2, color: 'var(--menu-fg)' }));

export const menuRowLabel = style(inRecipes({ minWidth: 0, flex: 1 }));

/** What a row says on its far side: a shortcut, a rate, a state. */
export const menuRowTrailing = style(inRecipes({
  flexShrink: 0,
  marginInlineStart: 'auto',
  fontSize: 'var(--font-caption)',
  color: 'var(--menu-icon)',
}));

/** The source label shared by the phone and desktop model pickers. */
export const modelSourceTag = style(inRecipes({
  paddingInline: 'var(--spacing-xs)',
  border: '1px solid var(--border-color)',
  borderRadius: '999px',
  background: 'var(--muted)',
  color: 'var(--text-secondary)',
  fontSize: 'var(--font-caption)',
  whiteSpace: 'nowrap',
}));

/**
 * The chosen row of a choice: a check at the trailing edge (pushed there even when the label does not grow), so every label of the list starts on one edge.
 * ❌ A leading tick column, a coloured tick, a tick only some rows reserve room for.
 */
export const menuRowCheck = style(inRecipes({ flexShrink: 0, width: 16, height: 16, marginInlineStart: 'auto', color: 'var(--menu-fg)' }));

/** The › of a row that opens a nested list. */
export const menuRowChevron = style(inRecipes({ flexShrink: 0, width: 14, height: 14, marginInlineStart: 'auto', color: 'var(--menu-icon)' }));

/** A row that is open on its submenu stays marked while the pointer is in the submenu. */
export const menuSubmenuRow = style(inRecipes({
  selectors: { '&[data-popup-open]': { backgroundColor: 'var(--menu-item-hover)' } },
}));

/** Lines only between groups of a different kind (actions / toggles / the irreversible), across the full width. */
export const menuSeparator = style(inRecipes({
  height: 1,
  margin: '4px -4px',
  backgroundColor: 'var(--border)',
}));

/** A group's title, inside its group, starting where the rows' content starts (the row's 12px). */
export const menuGroupLabel = style(inRecipes({
  padding: '4px 12px',
  fontSize: 'var(--font-caption)',
  color: 'var(--menu-icon)',
}));

/** A line of text in a menu that is not a row: a notice, an empty list, why a choice is locked. */
export const menuNote = style(inRecipes({
  padding: 'var(--gg-menu-item-padding, 8px 12px)',
  fontSize: 'var(--font-body)',
  color: 'var(--menu-icon)',
}));

/**
 * The search field over a long list: it stays on top while the rows under it scroll. Across the full width of the
 * 4px-padded surface, its icon on the rows' icon edge (surface padding + the row's 12px); a surface without padding sets
 * `--gg-menu-padding: 0`.
 */
export const menuSearch = style(inRecipes({
  position: 'sticky',
  top: 'calc(-1 * var(--gg-menu-padding, 4px))',
  zIndex: 1,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: 'calc(-1 * var(--gg-menu-padding, 4px)) calc(-1 * var(--gg-menu-padding, 4px)) 4px',
  padding: '8px calc(var(--gg-menu-padding, 4px) + 12px)',
  borderBottom: '1px solid var(--border)',
  backgroundColor: 'inherit',
  color: 'var(--menu-icon)',
}));

/**
 * The search field's twin at the bottom: an action a long list must not scroll away (the folder menu's 「选其他文件夹…」).
 * It stays at the foot of the surface while the rows above it scroll, over the surface's padding as the field is.
 */
export const menuPinnedFooter = style(inRecipes({
  position: 'sticky',
  bottom: 'calc(-1 * var(--gg-menu-padding, 4px))',
  zIndex: 1,
  margin: '4px calc(-1 * var(--gg-menu-padding, 4px)) calc(-1 * var(--gg-menu-padding, 4px))',
  padding: 'var(--gg-menu-padding, 4px)',
  borderTop: '1px solid var(--border)',
  backgroundColor: 'inherit',
}));

// The magnifier fills the rows' 20px icon slot (a 14px glyph, centred), so the typed text starts where a row's label does.
globalStyle(`${menuSearch} > svg:first-child`, inRecipes({ boxSizing: 'content-box', flexShrink: 0, width: 14, height: 14, paddingInline: 3 }));

export const menuSearchInput = style(inRecipes({
  minWidth: 0,
  flex: 1,
  border: 'none',
  background: 'transparent',
  outline: 'none',
  fontSize: 'var(--font-body)',
  color: 'var(--menu-fg)',
  selectors: { '&::placeholder': { color: 'var(--menu-icon)' } },
}));
