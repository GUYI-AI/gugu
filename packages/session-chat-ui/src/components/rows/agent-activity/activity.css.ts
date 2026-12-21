import { style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';
import { ACTIVITY_METRICS as metrics } from './activity-metrics';

export const row = style({
  position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center',
  minHeight: metrics.height, minWidth: 0, fontSize: vars.typeChromeTinyFontSize, lineHeight: '18px', color: vars.fgMuted,
});
export const toggle = style({
  position: 'absolute', inset: 0, border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer',
  selectors: { '&:focus-visible:not([data-pointer-focus])': { outline: `2px solid ${vars.fgMuted}`, outlineOffset: -2 } },
});
export const inline = style({
  display: 'inline-flex', alignItems: 'center', gap: metrics.gap, maxWidth: '100%',
  minWidth: 0, boxSizing: 'border-box', pointerEvents: 'none', padding: `${metrics.paddingY}px ${metrics.paddingX}px`,
});
export const line = style({ display: 'flex', height: metrics.lineHeight, whiteSpace: 'pre', alignItems: 'baseline' });
export const hanging = style({ flex: '0 0 0px', width: 0, overflow: 'hidden', whiteSpace: 'pre' });
export const icon = style({ flex: '0 0 auto', width: metrics.icon, height: metrics.icon });
export const chevron = style({ flex: '0 0 auto', width: metrics.chevron, height: metrics.chevron, transition: 'transform 200ms ease',
  '@media': { '(prefers-reduced-motion: reduce)': { transition: 'none' } } });

export const previewButton = style({
  all: 'unset', minWidth: 0, overflow: 'hidden', cursor: 'pointer', pointerEvents: 'auto', color: 'inherit',
  selectors: {
    '&:focus-visible:not([data-pointer-focus])': { outline: '2px solid currentColor' },
    '[data-navigate="true"] &::after': { content: '""', position: 'absolute', inset: 0 },
  },
});
export const preview = style({
  position: 'fixed', inset: 'auto', margin: 0, padding: 8, width: 'min(360px, calc(100vw - 24px))',
  maxHeight: 'min(420px, 65dvh)', overflow: 'auto', overscrollBehavior: 'contain', boxSizing: 'border-box',
  background: vars.bg, color: vars.fg, border: '1px solid ' + vars.border, borderRadius: 14,
  boxShadow: `0 8px 32px color-mix(in srgb, ${vars.fg} 14%, transparent)`, fontSize: vars.typeChromeTinyFontSize, lineHeight: '1.55',
});
export const entry = style({
  all: 'unset', display: 'block', boxSizing: 'border-box', width: '100%', padding: '7px 10px',
  cursor: 'pointer', borderRadius: 8, overflowWrap: 'anywhere', whiteSpace: 'normal',
  ':hover': { background: vars.bgHover },
  selectors: {
    '&:focus-visible:not([data-pointer-focus])': { outline: '1px solid currentColor' },
    '&[data-activity-message]': { display: 'flex', gap: 8, alignItems: 'baseline' },
    '&[aria-expanded="true"]': { background: vars.bgHover },
  },
});
export const snippet = style({ color: vars.fgMuted, display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });

export const hint = style({ padding: '4px 10px 6px', color: vars.fgMuted });
export const heading = style({ display: 'flex', justifyContent: 'space-between', gap: 8, whiteSpace: 'nowrap' });
export const spaceName = style({ overflow: 'hidden', textOverflow: 'ellipsis' });
export const direction = style({ color: vars.fgMuted, flexShrink: 0 });
export const excerpt = style({ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' });
