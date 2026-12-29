import { style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

export const step = style({ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, width: '100%',
  border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer',
  fontFamily: vars.fontSans, color: vars.fgPassive, selectors: { '&:disabled': { cursor: 'default' } }, '@media': { '(hover: hover)': { selectors: { '&:hover:not(:disabled)': { color: vars.fg } } } } });
// flow-root: the panel's bottom margin is part of the row's height, as measured.
export const row = style({ display: 'flow-root', minWidth: 0, color: vars.fgPassive });
export const slot = style({ width: 12, flexShrink: 0, display: 'flex', alignItems: 'center', order: 1, selectors: { '&:empty': { display: 'none' } } });
export const name = style({ flexShrink: 0, whiteSpace: 'nowrap' });
export const detail = style({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  fontFamily: vars.typeCodeFontFamily, fontSize: 12, lineHeight: '20px' });
export const status = style({ flexShrink: 0, marginLeft: 'auto', fontSize: 12 });
