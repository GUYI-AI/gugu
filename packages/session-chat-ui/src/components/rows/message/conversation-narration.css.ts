import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

export const root = style({ minWidth: 0, color: vars.fgMuted, fontFamily: vars.fontSans });
/** Desktop progress reads one step darker than its tally line (run-log design B). */
export const desktop = style({ color: vars.fgBody });
export const trigger = style({ display: 'block', width: '100%', height: 32, boxSizing: 'border-box',
  border: 0, background: 'transparent', padding: '6px 0 6px 20px', textAlign: 'left',
  overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', color: 'inherit',
  fontFamily: vars.fontSans, fontSize: 'inherit', lineHeight: 'inherit', cursor: 'pointer',
  selectors: { '&:disabled': { cursor: 'default' }, '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.fgMuted}`, outlineOffset: -1 } } });
export const expandedTrigger = style({ height: 'auto', paddingLeft: 0, whiteSpace: 'normal', overflow: 'visible', userSelect: 'text' });
export const body = style({ padding: '0 0 6px 20px', vars: { [vars.fgBody]: vars.fgMuted } });
export const code = style({ fontFamily: vars.fontMono, background: vars.codeInlineBg, borderRadius: 4 });
// The opened progress text keeps the desktop progress colour.
globalStyle(`${desktop} ${body}`, { vars: { [vars.fgBody]: 'inherit' } });
