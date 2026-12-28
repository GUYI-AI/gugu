import { globalStyle, style } from '@vanilla-extract/css';
import { menuRow } from '@session-ui/styles/recipes/menu.css';
import { tokenVars } from '@session-ui/theme/tokens.css';

// @提及 / 斜杠命令的弹层。表面、行、组标题、行尾提示都是菜单那一份(@@@one-menu-look,styles/recipes/menu.css.ts);
// 这里只写这个弹层自己的排法。它由 TipTap 的 suggestion 插件按光标位置定位,没有 Base UI 的
// `--available-height`,所以列表自己封一个高度(240px)。

/** The list's width; its placement keeps the same room for it (`popupPlacement`). */
export const popupWidth = 360;

export const popupRoot = style({
  zIndex: 'var(--z-menu, 50)',
  // One width, whatever the rows say: a list that follows its longest row changes width with every letter typed.
  width: `min(${popupWidth}px, calc(100vw - 16px))`,
  // The list below scrolls; the surface itself does not.
  overflow: 'hidden',
  padding: 0,
});

/** Docked to a box (a phone's composer, `docked`): as wide as the box, whatever its width. */
export const popupDocked = style({});

export const popupHeader = style({
  borderBottom: '1px solid var(--border)',
});

export const popupList = style({
  // A long menu's cap (@@@menu-long-list), less when the window has less room (`--popup-room`, popupPlacement).
  maxHeight: 'min(420px, var(--popup-room, 420px))',
  overflowY: 'auto',
  // The 4px above the first and below the last item is the list's own padding (GrowingList `padding`).
  padding: '0 4px',
  // A mouse host's scrollbar takes 4px (tokens.css): both sides reserve it in place of the padding, so a row stands 4px
  // from either edge whether the list scrolls or not.
  '@media': { '(hover: hover) and (pointer: fine)': { paddingInline: 0, scrollbarGutter: 'stable both-edges' } },
});

/** The ↵ of the highlighted row. Every row keeps its place, so a note before it does not move with the highlight. */
export const popupItemHint = style({ width: 16, textAlign: 'end' });

export const popupSection = style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between' });

/** As tall as the title's line, so a title with an action is no taller than one without. */
export const popupSectionAction = style({
  display: 'flex',
  width: 24,
  height: 24,
  marginBlock: -4,
  marginInlineEnd: -4,
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 'var(--radius-control)',
  cursor: 'pointer',
  selectors: { '&[data-highlighted]': { backgroundColor: 'var(--menu-item-hover)', color: 'var(--menu-fg)' } },
});

export const popupItemStacked = style({ alignItems: 'flex-start' });

export const popupItemTextStack = style({
  display: 'flex',
  minWidth: 0,
  flex: '1 1 0%',
  flexDirection: 'column',
  gap: '0.125rem',
});

/** 用字重代替图标区分条目(见 ComboboxPopupItem.strong)。 */
export const popupItemLabelStrong = style({ fontWeight: 600 });

export const popupItemAvatar = style({
  display: 'flex',
  width: '1.25rem',
  height: '1.25rem',
  flexShrink: 0,
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: '50%',
  backgroundColor: 'color-mix(in srgb, var(--menu-fg) 6%, transparent)',
  color: 'var(--menu-icon)',
  fontSize: '0.5625rem',
  fontWeight: 500,
  lineHeight: 1,
});

export const popupItemLabel = style({
  flexGrow: 1,
  flexShrink: 1,
  flexBasis: 'auto',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const popupItemDescription = style({
  // The muted description gives way entirely before the label loses a letter.
  flexGrow: 0,
  flexShrink: 100000,
  flexBasis: 'auto',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: 'var(--font-caption)',
  color: 'var(--menu-icon)',
});

export const popupItemDescriptionMono = style([
  popupItemDescription,
  {
    fontFamily: tokenVars.fontMono,
    letterSpacing: '-0.025em',
  },
]);

export const popupDismiss = style({
  display: 'inline-flex',
  width: '1rem',
  height: '1rem',
  flexShrink: 0,
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 'var(--radius-control)',
  opacity: 0.5,
  selectors: {
    '&:hover': { opacity: 1 },
  },
});

/** A docked list's single-line rows are a dense touch list: 32 high, not a menu's touch-height rows (unlayered: over the recipe). */
globalStyle(`${popupDocked} ${menuRow}:not(${popupItemStacked})`, { minHeight: 32, paddingBlock: 0, paddingInline: 8 });

/** Its list shows four 32px rows at most, the rest scrolls (the list's 4px padding above and below). */
globalStyle(`${popupDocked} ${popupList}`, { maxHeight: 'calc(4 * 32px + 8px)' });

/** Who a docked row is keeps its place at the row's end; a long name is the one that gives way. */
globalStyle(`${popupDocked} ${popupItemDescription}`, { flexShrink: 0 });
