import { style } from '@vanilla-extract/css';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { composerRoot } from './chat-composer.css';
import { tokenVars } from '@session-ui/theme/tokens.css';

export const status = style({
  alignSelf: 'center',
  maxWidth: '100%',
  overflowWrap: 'anywhere',
  fontSize: tokenVars.textTiny,
  lineHeight: tokenVars.textTinyLineHeight,
  color: vars.foregroundMuted,
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { gridColumn: '1 / -1', whiteSpace: 'normal' },
  },
});

/** Full failure text and retry stay available without enlarging every healthy tile. */
export const mobileError = style({
  display: 'none',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      display: 'flex', flexWrap: 'wrap', gap: '0.25rem', gridColumn: '1 / -1',
      minWidth: 0, overflowWrap: 'anywhere', fontSize: tokenVars.textTiny,
      lineHeight: tokenVars.textTinyLineHeight, color: vars.foregroundError,
    },
  },
});

/** Desktop keeps the chip as the grid item; a phone tile stacks its quality action under the picture. */
export const mobileCell = style({
  display: 'contents',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: 0 },
  },
});

export const mobileQuality = style({
  display: 'none',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      display: 'block', padding: 0, border: 'none', background: 'none', font: 'inherit',
      fontSize: tokenVars.textTiny, lineHeight: tokenVars.textTinyLineHeight, color: vars.link,
      whiteSpace: 'nowrap', textAlign: 'center', cursor: 'pointer',
    },
    '&:disabled': { opacity: 0.5, cursor: 'default' },
    '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.border1}` },
  },
});

/** The phone tile's 「只读」 toggle, in the corner across from the quality one; filled while it is on. */
export const mobileReadOnly = style({
  display: 'none',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      position: 'absolute', right: '0.125rem', bottom: '0.125rem',
      width: '1.25rem', height: '1.25rem', padding: 0,
      backgroundColor: vars.surfaceBase, color: vars.foregroundMuted, borderRadius: tokenVars.radiusSm,
    },
    [`${composerRoot}[data-mobile] &[aria-pressed="true"], [data-phone-shell] &[aria-pressed="true"]`]: { color: vars.link },
    '&:disabled': { opacity: 0.5 },
    '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.border1}` },
  },
});

export const mobileName = style({
  display: 'none',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      display: 'block', position: 'absolute', width: '1px', height: '1px',
      padding: 0, margin: '-1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap',
    },
  },
});
