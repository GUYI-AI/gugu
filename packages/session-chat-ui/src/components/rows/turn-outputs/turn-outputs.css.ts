import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

export const SIZE = 136;
export const GAP = 4;
export const MAX_COLUMNS = 5;

const entering = keyframes({
  from: { opacity: 0, transform: 'translateY(6px) scale(.92)', filter: 'blur(6px)' },
  to: { opacity: 1, transform: 'none', filter: 'none' },
});
const drift = keyframes({
  '0%': { transform: 'translate(-12%, -8%)' },
  '50%': { transform: 'translate(10%, 6%) rotate(25deg) scale(1.15)' },
  '100%': { transform: 'translate(-6%, 12%) rotate(-15deg) scale(1.05)' },
});
const driftSecondary = keyframes({
  from: { transform: 'translate(10%, 8%)' },
  to: { transform: 'translate(-12%, -10%) rotate(-30deg) scale(1.15)' },
});
const sweeping = keyframes({ '0%': { transform: 'translateX(-120%)' }, '55%, 100%': { transform: 'translateX(120%)' } });
const rotating = keyframes({ to: { transform: 'rotate(360deg)' } });
const revealing = keyframes({
  '0%': { opacity: 0, filter: 'blur(18px)', transform: 'scale(1.06)' },
  '70%': { opacity: 1, filter: 'brightness(1.14)' },
  '100%': { opacity: 1, filter: 'none', transform: 'none' },
});

export const grid = style({
  display: 'flex', flexWrap: 'wrap', gap: GAP, maxWidth: SIZE * MAX_COLUMNS + GAP * (MAX_COLUMNS - 1),
});
export const tile = style({
  width: SIZE, maxWidth: '100%', aspectRatio: '1', position: 'relative', overflow: 'hidden', borderRadius: 8,
  background: vars.bg1, color: vars.fg,
  '@media': {
    '(prefers-reduced-motion: no-preference)': {
      selectors: { '&[data-animate]': { animation: `${entering} .55s cubic-bezier(.2,.8,.2,1) var(--output-delay, 0ms) both` } },
    },
  },
});
export const surface = style({
  position: 'absolute', inset: 0, width: '100%', height: '100%', padding: 0, borderRadius: 'inherit',
  display: 'grid', placeItems: 'center', isolation: 'isolate', overflow: 'hidden',
  font: 'inherit', color: 'inherit', textAlign: 'left', background: 'transparent', border: 0,
  boxShadow: `inset 0 0 0 1px ${vars.border}`,
  selectors: {
    '&:not(:disabled)': { cursor: 'pointer' },
    '&:focus-visible:not([data-pointer-focus])': { outline: `2px solid ${vars.link}`, outlineOffset: -2 },
  },
});
const glow = style({ position: 'absolute', inset: '-35%', pointerEvents: 'none',
  '@media': { '(prefers-reduced-motion: reduce)': { display: 'none' } },
});
export const ink = style([glow, {
  filter: 'blur(16px)',
  background: `radial-gradient(circle at 30% 35%, color-mix(in oklab, ${vars.fg} 20%, transparent), transparent 45%),
    radial-gradient(circle at 70% 65%, color-mix(in oklab, ${vars.fg} 15%, transparent), transparent 45%)`,
  animation: `${drift} 7s ease-in-out var(--output-delay, 0ms) infinite alternate`,
}]);
export const inkSecondary = style([glow, {
  filter: 'blur(22px)',
  background: `radial-gradient(circle at 22% 78%, color-mix(in oklab, ${vars.fg} 13%, transparent), transparent 42%),
    radial-gradient(circle at 80% 22%, color-mix(in oklab, ${vars.fg} 17%, transparent), transparent 45%)`,
  animation: `${driftSecondary} 9s ease-in-out var(--output-delay, 0ms) infinite alternate`,
}]);
export const scan = style([glow, {
  inset: '-20%',
  background: `linear-gradient(115deg, transparent 38%, color-mix(in srgb, ${vars.bg} 80%, transparent) 50%, transparent 62%)`,
  animation: `${sweeping} 3s cubic-bezier(.45,0,.2,1) var(--output-delay, 0ms) infinite`,
}]);
export const finishScan = style([glow, {
  inset: '-20%',
  background: `linear-gradient(115deg, transparent 38%, color-mix(in srgb, ${vars.bg} 70%, transparent) 50%, transparent 62%)`,
  animation: `${sweeping} 1.3s ease-out calc(240ms + var(--output-finish-delay, 0ms)) both`,
}]);
export const ring = style({
  position: 'absolute', inset: 0, borderRadius: 'inherit', padding: 1.5, pointerEvents: 'none',
  maskImage: 'linear-gradient(currentColor 0 0), linear-gradient(currentColor 0 0)', maskClip: 'content-box, border-box', maskComposite: 'exclude',
  selectors: { '&::before': { content: '""', position: 'absolute', inset: '-35%',
    background: `conic-gradient(transparent 200deg, color-mix(in oklab, ${vars.fg} 45%, transparent) 310deg, ${vars.fg} 352deg, transparent 360deg)`,
    animation: `${rotating} 2.6s linear var(--output-delay, 0ms) infinite` } },
  '@media': { '(prefers-reduced-motion: reduce)': { display: 'none' } },
});
export const image = style({ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' });
globalStyle(`${tile}[data-generated][data-animate] ${image}`, {
  '@media': { '(prefers-reduced-motion: no-preference)': { animation: `${revealing} .65s ease-out var(--output-finish-delay, 0ms) both` } },
});
export const pill = style({
  position: 'relative', background: `color-mix(in oklab, ${vars.bg} 72%, transparent)`,
  boxShadow: `inset 0 0 0 1px ${vars.border}`, borderRadius: vars.radiusFull, padding: '2px 10px',
  fontSize: 12, lineHeight: '18px', textAlign: 'center', color: vars.fg, maxWidth: '95%',
});
export const document = style({
  position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: 'end',
  alignItems: 'start', padding: 12, minWidth: 0, background: vars.bg, boxShadow: `inset 0 0 0 1px ${vars.border}`, borderRadius: 'inherit',
});
globalStyle(`${document} > span`, { display: 'flex', width: 28, height: 28, marginBottom: 'auto', color: vars.fg });
globalStyle(`${document} svg`, { width: 28, height: 28 });
globalStyle(`${document} strong`, {
  display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden',
  overflowWrap: 'anywhere', fontSize: vars.typeChromeFontSize, lineHeight: '18px', fontWeight: 500,
});
globalStyle(`${document} small`, { fontSize: vars.typeChromeTinyFontSize, lineHeight: '14px', color: vars.fgMuted, marginTop: 2, overflowWrap: 'anywhere' });
export const menu = style({ position: 'absolute', top: 6, right: 6, containerType: 'inline-size', width: 28 });
export const videoReference = style([image, { opacity: .55, transform: 'scale(1.18)', filter: 'blur(9px)' }]);
export const videoPlay = style([pill, {
  display: 'grid', placeItems: 'center', width: 36, height: 36, padding: 0,
}]);
export const videoDuration = style([pill, {
  position: 'absolute', right: 6, bottom: 6, padding: '0 6px', fontVariantNumeric: 'tabular-nums',
}]);

const shimmer = keyframes({
  to: { backgroundPosition: '-120% 0' },
});

export const pendingLabel = style({
  position: 'relative',
  '@media': {
    '(prefers-reduced-motion: no-preference) and (forced-colors: none)': {
      backgroundImage: `linear-gradient(110deg, ${vars.fg} 35%, ${vars.fgMuted} 50%, ${vars.fg} 65%)`,
      backgroundSize: '240% 100%',
      backgroundClip: 'text',
      color: 'transparent',
      animation: `${shimmer} 3s linear infinite`,
    },
  },
});
