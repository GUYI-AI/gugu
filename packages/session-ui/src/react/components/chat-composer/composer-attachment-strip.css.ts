import { style } from '@vanilla-extract/css';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { attachmentRetry, composerRoot } from './chat-composer.css';
import { tokenVars } from '@session-ui/theme/tokens.css';

/** The files alone: a phone chat scrolls them sideways, elsewhere they wrap with what stands beside them. */
export const files = style({ display: 'contents' });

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

/**
 * Why a file did not go up, in full, without enlarging every healthy tile. On desktop the chip already says 「上传失败」 and
 * holds the retry, so only a reason of its own has a line; a phone's tile has no words, so each failure has one, with its retry.
 */
export const error = style({
  display: 'flex', flexWrap: 'wrap', gap: '0.25rem', flexBasis: '100%', paddingInline: '0.625rem',
  minWidth: 0, overflowWrap: 'anywhere', fontSize: tokenVars.textTiny,
  lineHeight: tokenVars.textTinyLineHeight, color: vars.foregroundMuted,
  selectors: {
    '&[data-generic]': { display: 'none' },
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { display: 'flex', gridColumn: '1 / -1', color: vars.foregroundError },
  },
});

export const errorRetry = style([attachmentRetry, {
  display: 'none',
  selectors: { [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { display: 'inline' } },
}]);

export const mobileName = style({
  display: 'none',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      display: 'block', position: 'absolute', width: '1px', height: '1px',
      padding: 0, margin: '-1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap',
    },
  },
});
