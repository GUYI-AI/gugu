import { fallbackVar, style } from '@vanilla-extract/css';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { tokenVars } from '@session-ui/theme/tokens.css';

// The shell (background, border, radius) is the composer's own `composerShell`: the card stands where the input was.
export const card = style({
  gap: '0.5rem',
  padding: '0.75rem',
  outline: 'none',
  fontSize: tokenVars.textSm,
  selectors: { '&:focus-visible:not([data-pointer-focus])': { borderColor: vars.border1 } },
});

// The icon leads the title's first line: wrapped lines return to the card's left edge, the edge of everything below.
// Top-aligned and pushed down by half the spare line height, it centres on the first line, not on the text baseline.
export const icon = style({
  display: 'inline-block', verticalAlign: 'top', width: '0.875rem', height: '0.875rem',
  marginTop: 'calc((1lh - 0.875rem) / 2)', marginInlineEnd: '0.375rem', color: vars.foregroundMuted,
});

// Controls beside a wrapped title follow its first line, as its icon does, not the middle of the block.
export const header = style({ alignItems: 'flex-start' });

// One title line tall (the notice band title's 13px × 1.375): what sits in it centres on the first line.
export const firstLine = style({
  display: 'flex', alignItems: 'center', flexShrink: 0, height: `calc(${fallbackVar(tokenVars.textSm, '13px')} * 1.375)`,
});

export const title = style({ color: vars.foreground, flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontWeight: 500 });

export const prose = style({ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });

export const detail = style({
  margin: 0,
  padding: '0.375rem 0.5rem',
  borderRadius: tokenVars.radiusMd,
  backgroundColor: vars.surfaceBase,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  overflowY: 'auto',
});

// The shared Textarea, bare and flush: the card's own edge is the field's edge.
export const note = style({ flex: 1, minWidth: 0, minHeight: 0, maxHeight: '6rem', padding: '0.25rem 0', resize: 'none' });

// Desktop: the note, then the answers on its right. Phone: everything stacked, full width.
export const footer = style({
  display: 'flex',
  alignItems: 'flex-end',
  gap: '0.5rem',
  selectors: { '[data-mobile] > &': { flexDirection: 'column', alignItems: 'stretch' } },
});

export const answers = style({
  display: 'flex',
  justifyContent: 'flex-end',
  gap: '0.375rem',
  marginLeft: 'auto',
  selectors: { '[data-mobile] &': { flexDirection: 'column', alignItems: 'stretch', marginLeft: 0 } },
});

export const hint = style({ marginLeft: '0.375rem', fontFamily: 'inherit', fontSize: tokenVars.textTiny, opacity: 0.7 });
