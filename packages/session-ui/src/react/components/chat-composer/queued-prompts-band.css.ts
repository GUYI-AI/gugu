import { keyframes, style } from '@vanilla-extract/css';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { tokenVars } from '@session-ui/theme/tokens.css';
import { durFast } from '@session-ui/styles/effects/animations.css';

// @@@queue-tray 的外形:贴在输入框上沿、左右各收进输入框的圆角半径(落在它平直的上边上,圆角处不留缝)的一块托盘,
// 顶部圆角、没有下边,下沿压进输入框 1px
// (输入框在 DOM 里排在后面,它的上边画在托盘之上)。底色是输入框底色压一层前景:亮色略深、暗色略浅,两边都不透明。
const composerBg = `var(--composer-bg, ${vars.surfaceBaseEmphasis})`;
const trayBg = `color-mix(in oklab, ${vars.foreground} 4%, ${composerBg})`;
const ease = `${durFast} ease-in-out`;

export const tray = style({
  display: 'grid',
  gridTemplateRows: 'auto 0fr',
  margin: `0 ${tokenVars.radiusThread} -1px`,
  border: `1px solid ${vars.border}`,
  borderBottom: 0,
  borderRadius: `${tokenVars.radiusSurface} ${tokenVars.radiusSurface} 0 0`,
  backgroundColor: trayBg,
  color: vars.foregroundMuted,
  fontSize: tokenVars.textTiny,
  overflow: 'hidden',
  transition: `grid-template-rows ${ease}`,
  selectors: {
    '&:not([data-open])': { alignSelf: 'flex-start', width: 'max-content', maxWidth: `calc(100% - 2 * ${tokenVars.radiusThread})` },
    '&[data-open]': { gridTemplateRows: 'auto 1fr' },
  },
});

export const tab = style({
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  width: '100%',
  height: '2rem',
  padding: '0 0.5rem 0 0.75rem',
  border: 0,
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  selectors: {
    '&:hover': { color: vars.foreground },
    '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.border1}`, outlineOffset: -1 },
  },
});
export const tabIcon = style({ width: '0.875rem', height: '0.875rem', flexShrink: 0, color: vars.foregroundPassive });
// 最早那条的开头:最长 200px,超出省略。
export const first = style({
  flex: '0 1 auto', minWidth: 0, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  color: vars.foreground, opacity: 0.72, counterReset: 'inline-image',
});
// 新排进来一条:条数轻闪一下(不展开)。
const flashKeys = keyframes({ '40%': { color: vars.foreground } });
export const count = style({
  flexShrink: 0, whiteSpace: 'nowrap',
  selectors: { '&[data-flash]': { animation: `${flashKeys} 0.4s ease-in-out` } },
});
export const header = style({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
// Open only: folded, the words end one gap (8px) before the arrow.
export const spacer = style({ flex: 1 });
export const chevron = style({
  width: '0.875rem', height: '0.875rem', flexShrink: 0, transition: `transform ${ease}`,
  selectors: { [`${tray}[data-open] &`]: { transform: 'rotate(180deg)' } },
});

// Folded, the rows are still laid out (for the open transition) but add nothing to the tag's width: the tag is as
// wide as its own line.
export const body = style({
  minHeight: 0, overflow: 'hidden',
  selectors: { [`${tray}:not([data-open]) &`]: { width: 0 } },
});
export const list = style({
  display: 'flex',
  flexDirection: 'column',
  padding: '0 0.25rem 0.25rem',
  maxHeight: '30dvh',
  overflowX: 'hidden',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
});

export const row = style({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: '0.5rem',
  minHeight: '2rem',
  padding: '0 0.25rem 0 0.5rem',
  borderRadius: tokenVars.radiusMd,
  color: vars.foregroundMuted,
  fontSize: tokenVars.textSm,
  selectors: {
    '&[draggable="true"]': { cursor: 'grab' },
    '&:hover, &:has(:focus-visible:not([data-pointer-focus]))': { backgroundColor: composerBg, color: vars.foreground },
    '&[data-dragging]': { opacity: 0.56, cursor: 'grabbing' },
    '&[data-editing]': { opacity: 0.6 },
    '&[data-drag-over]': { backgroundColor: vars.surfaceSelected },
  },
});

export const grip = style({
  display: 'flex', alignItems: 'center', justifyContent: 'center', width: '0.875rem', height: '1.25rem',
  padding: 0, border: 0, background: 'none', color: vars.foregroundPassive, cursor: 'inherit',
  selectors: { '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.border1}`, borderRadius: tokenVars.radiusXs } },
});
export const gripIcon = style({ width: '0.875rem', height: '0.875rem' });

export const promptText = style({
  minWidth: 0,
  border: 0,
  backgroundColor: 'transparent',
  padding: 0,
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  lineHeight: '1.25rem',
  // A picture in the words is an "Image N" chip (InlineImageChip), N counted per prompt.
  counterReset: 'inline-image',
  cursor: 'inherit',
  selectors: {
    '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.border1}`, outlineOffset: 2 },
    '&[data-locked="true"]': { cursor: 'default' },
  },
});
export const emptyText = style({ color: vars.foregroundMuted });

// 平时只有原文;悬停(或键盘进到这一行、或它的「⋯」开着)才露出动作。动作占自己那一列,长原文盖不到它们。
// 只认键盘焦点:拖动时按下的把手也拿到焦点,用 :focus-within 的话,拖完那一行会一直亮着。键盘走到「插入」或「⋯」上时它们才露出。
export const actions = style({
  display: 'flex', alignItems: 'center', gap: '0.5rem', opacity: 0, transition: `opacity ${durFast}`,
  selectors: { [`${row}:hover &, &:has(:focus-visible:not([data-pointer-focus])), &:has([data-popup-open])`]: { opacity: 1 } },
});
export const actionIcon = style({ width: '0.875rem', height: '0.875rem', flexShrink: 0 });
export const sendNow = style({ whiteSpace: 'nowrap' });
export const menuLabel = style({ display: 'flex', flexDirection: 'column' });
export const menuNote = style({ color: 'var(--menu-icon)', fontSize: tokenVars.textTiny, lineHeight: 1.4, maxWidth: '16rem', whiteSpace: 'normal' });
