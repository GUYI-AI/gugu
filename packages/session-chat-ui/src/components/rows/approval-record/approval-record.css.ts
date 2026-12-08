import { style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

/** 「你允许了 Bash ⌄」: one quiet line in the conversation, where the request appeared. */
export const line = style({
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'flex-start',
  gap: '6px',
  width: '100%',
  padding: '3px 0',
  border: 0,
  background: 'transparent',
  color: vars.fgMuted,
  fontFamily: vars.fontSans,
  fontSize: '12px',
  lineHeight: '18px',
  textAlign: 'left',
  selectors: {
    '&[data-collapse-id]': { cursor: 'pointer' },
    '&[data-collapse-id]:hover': { color: vars.fg },
    '&:focus-visible:not([data-pointer-focus])': { outline: `2px solid ${vars.link}`, outlineOffset: '-2px' },
  },
});

export const icon = style({ flex: '0 0 14px', height: '18px', display: 'flex', alignItems: 'center' });

export const label = style({ flex: '0 1 auto', minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'normal' });

export const chevron = style({
  flex: '0 0 16px',
  height: '18px',
  display: 'flex',
  alignItems: 'center',
  transition: 'transform 150ms',
  selectors: { '&[data-open]': { transform: 'rotate(180deg)' } },
});

/** The words sent with a denial, under the line in a quote bar. */
export const note = style({
  boxSizing: 'border-box',
  marginLeft: '20px',
  paddingLeft: '8px',
  borderLeft: `2px solid ${vars.border}`,
  color: vars.fgBody,
  fontFamily: vars.fontSans,
  fontSize: '12px',
  lineHeight: '18px',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'normal',
});

/** The command or change, when the line is open: the thing that ran, so mono. */
export const detail = style({
  boxSizing: 'border-box',
  marginLeft: '20px',
  padding: '8px',
  borderRadius: vars.radiusXl,
  border: `1px solid ${vars.border}`,
  color: vars.fgBody,
  fontFamily: vars.fontMono,
  whiteSpace: 'pre-wrap',
  overflowY: 'auto',
});
