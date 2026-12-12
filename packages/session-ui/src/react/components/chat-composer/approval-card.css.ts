import { style } from '@vanilla-extract/css';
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

export const icon = style({ flexShrink: 0, width: '0.875rem', height: '0.875rem', color: vars.foregroundMuted });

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
