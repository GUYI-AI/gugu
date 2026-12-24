import { style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

/** File cards side by side; the sizes are `fileRowStyle()`'s. */
export const strip = style({
  vars: {
    '--gg-file-row-fg': vars.fg,
    '--gg-file-row-muted': vars.fgMuted,
    '--gg-file-row-ring': vars.border,
    '--gg-file-row-fill': vars.bgHover,
    '--gg-file-row-focus': vars.link,
  },
});

const button = {
  position: 'relative',
  flex: '0 0 auto',
  display: 'grid',
  placeItems: 'center',
  width: 28,
  height: 28,
  padding: 0,
  border: 0,
  borderRadius: vars.radiusMd,
  background: 'transparent',
  color: vars.fgMuted,
  cursor: 'pointer',
  selectors: {
    '&:hover': { background: vars.bgPress, color: vars.fg },
    '&:focus-visible:not([data-pointer-focus])': { outline: `2px solid ${vars.link}`, outlineOffset: '-2px' },
    // A finger's room, without moving anything.
    '&::after': { content: '""', position: 'absolute', inset: -8 },
  },
  '@media': { '(hover: hover)': { selectors: { '&::after': { inset: 0 } } } },
} as const;

/** The end of a card: its glyph's edge on the card's own padding. */
export const end = style({ ...button, marginRight: -7 });
export const onPicture = style({ ...button, background: vars.bg, boxShadow: `inset 0 0 0 1px ${vars.border}`, color: vars.fgBody });

/** The head's ⌄ turns over while the list is open. */
export const turn = style({
  flex: '0 0 auto', display: 'flex', color: vars.fgMuted, transition: 'transform 150ms',
  selectors: { '&[data-open]': { transform: 'rotate(180deg)' } },
  '@media': { '(prefers-reduced-motion: reduce)': { transition: 'none' } },
});
export const adds = style({ color: vars.diffAdded });
export const dels = style({ color: vars.diffDeleted });
