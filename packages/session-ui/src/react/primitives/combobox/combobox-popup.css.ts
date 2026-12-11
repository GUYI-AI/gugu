import { style } from '@vanilla-extract/css';
import { tokenVars } from '@session-ui/theme/tokens.css';

// @提及 / 斜杠命令的弹层。表面、行、组标题、行尾提示都是菜单那一份(@@@one-menu-look,styles/recipes/menu.css.ts);
// 这里只写这个弹层自己的排法。它由 TipTap 的 suggestion 插件按光标位置定位,没有 Base UI 的
// `--available-height`,所以列表自己封一个高度(240px)。

export const popupRoot = style({
  zIndex: 'var(--z-menu, 50)',
  minWidth: '220px',
  maxWidth: '340px',
  // The list below scrolls; the surface itself does not.
  overflow: 'hidden',
  padding: 0,
});

export const popupHeader = style({
  borderBottom: '1px solid var(--border)',
});

export const popupList = style({
  maxHeight: '240px',
  overflowY: 'auto',
  // The 4px above the first and below the last item is the list's own padding (GrowingList `padding`).
  padding: '0 4px',
});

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

/** A row the pointer can rest on before the keyboard reaches it. */
export const popupItemHover = style({
  selectors: { '&:hover': { backgroundColor: 'var(--menu-item-hover)' } },
});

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
  // Keep the primary label visible before allowing the description/path to take space.
  flexGrow: 1,
  flexShrink: 0,
  flexBasis: 'auto',
  minWidth: 0,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const popupItemDescription = style({
  // High flex-shrink so the muted description ellipsizes before the (short)
  // primary label, keeping the command/mention name visible.
  flexGrow: 0,
  flexShrink: 100,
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
