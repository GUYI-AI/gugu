import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

export const SIZE = 136;
export const GAP = 4;
export const MAX_COLUMNS = 5;
/** The name under a first screen. */
const FOOT = 56;
/** One finished work alone: two tiles wide, its first screen at 16:9. */
export const SINGLE_WIDTH = SIZE * 2 + GAP;
export const SINGLE_HEIGHT = 156 + FOOT;

const entering = keyframes({
  from: { opacity: 0, transform: 'translateY(6px) scale(.92)', filter: 'blur(6px)' },
  to: { opacity: 1, transform: 'none', filter: 'none' },
});
const motion = '(prefers-reduced-motion: no-preference) and (forced-colors: none)';
const drifting = keyframes({
  from: { transform: 'translate(-11%, 7%) rotate(-16deg) scale(1.1)' },
  to: { transform: 'translate(12%, -8%) rotate(18deg) scale(1.21)' },
});
const sweeping = keyframes({
  from: { transform: 'translateX(-102%)' },
  '56%, 100%': { transform: 'translateX(102%)' },
});
const rotating = keyframes({ to: { transform: 'rotate(1turn)' } });
const revealing = keyframes({
  from: { opacity: .4, filter: 'blur(10px)', transform: 'scale(1.05)' },
  to: { opacity: 1, filter: 'none', transform: 'none' },
});

export const grid = style({
  display: 'flex', flexWrap: 'wrap', gap: GAP, maxWidth: SIZE * MAX_COLUMNS + GAP * (MAX_COLUMNS - 1),
});
export const tile = style({
  width: SIZE, maxWidth: '100%', aspectRatio: '1', position: 'relative', overflow: 'hidden', borderRadius: 8,
  background: vars.bg1, color: vars.fg,
  selectors: { '&[data-single]': { width: SINGLE_WIDTH, height: SINGLE_HEIGHT, aspectRatio: 'auto' } },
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
  selectors: {
    '&::after': {
      content: '""', position: 'absolute', inset: 0, borderRadius: 'inherit',
      boxShadow: `inset 0 0 0 1px ${vars.border}`, pointerEvents: 'none',
    },
    '&:not(:disabled)': { cursor: 'pointer' },
    // On the line above the card's contents: a picture covers the button's own outline.
    '&:focus-visible:not([data-pointer-focus])': { outline: 'none' },
    '&:focus-visible:not([data-pointer-focus])::after': { outline: `2px solid ${vars.link}`, outlineOffset: -2 },
  },
});
export const pending = style({
  position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', isolation: 'isolate',
  borderRadius: 'inherit', overflow: 'hidden', background: vars.bg,
  boxShadow: `inset 0 0 0 1px ${vars.border}`,
});
export const pendingLabel = style({
  position: 'relative', padding: '4px 10px', fontSize: 12, lineHeight: '16px',
  fontWeight: 500, textAlign: 'center', color: vars.fg,
});
const ink = (amount: number) => `color-mix(in oklab, ${vars.fg} ${amount}%, transparent)`;
export const glow = style({
  position: 'absolute', inset: '-20%', pointerEvents: 'none',
  background: `radial-gradient(ellipse at 27% 25%, ${ink(28)}, transparent 54%),
    radial-gradient(ellipse at 76% 78%, ${ink(19)}, transparent 52%)`,
  '@media': { [motion]: { animation: `${drifting} 5.8s ease-in-out var(--output-delay, 0ms) infinite alternate` } },
});
const scan = style({
  position: 'absolute', inset: '-18%', pointerEvents: 'none', display: 'none',
  background: `linear-gradient(115deg, transparent 34%, ${ink(11)} 45%, ${ink(21)} 50%, transparent 62%)`,
  '@media': { [motion]: { display: 'block' } },
});
export const pendingScan = style([scan, {
  '@media': { [motion]: { animation: `${sweeping} 3.8s cubic-bezier(.45,0,.2,1) var(--output-delay, 0ms) infinite` } },
}]);
export const finishScan = style([scan, {
  '@media': { [motion]: { animation: `${sweeping} 1.25s ease-out calc(140ms + var(--output-finish-delay, 0ms)) both` } },
}]);
export const ring = style({
  position: 'absolute', inset: 0, borderRadius: 'inherit', padding: 1.5, pointerEvents: 'none', display: 'none',
  maskImage: 'linear-gradient(currentColor 0 0), linear-gradient(currentColor 0 0)',
  maskClip: 'content-box, border-box', maskComposite: 'exclude',
  '@media': {
    [motion]: {
      display: 'block',
      selectors: { '&::before': {
        content: '""', position: 'absolute', inset: '-36%',
        background: `conic-gradient(transparent 150deg, ${ink(26)} 247deg, ${ink(69)} 315deg, ${vars.fg} 348deg, transparent 360deg)`,
        animation: `${rotating} 3s linear var(--output-delay, 0ms) infinite`,
      } },
    },
  },
});
export const image = style({ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' });
/** Fills its area from the top, where a page and a tall screenshot begin. */
export const openedImage = style([image, { objectPosition: 'top', selectors: { '&[data-waiting]': { visibility: 'hidden' } } }]);
export const reveal = style({
  '@media': { [motion]: {
    selectors: { [`${tile}[data-animate] &`]: {
      animation: `${revealing} .85s cubic-bezier(.2,.7,.2,1) var(--output-finish-delay, 0ms) both`,
    } },
  } },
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
/** The picture over the name, or the mark that stands for it. White paper on a white card needs the line under it. */
export const picture = style({
  position: 'absolute', inset: `0 0 ${FOOT}px`, overflow: 'hidden', display: 'grid', placeItems: 'center',
  background: vars.bg1, borderBottom: `1px solid ${vars.border}`,
});
globalStyle(`${picture} svg`, { width: 28, height: 28 });
/** Lies over the card's button: a click on the name is a click on the card, only the menu button takes its own. */
export const foot = style({ position: 'absolute', inset: 'auto 0 0', height: FOOT, containerType: 'inline-size', pointerEvents: 'none' });
export const footRow = style({
  height: '100%', padding: '0 8px 0 12px', display: 'flex', alignItems: 'center', gap: 4,
  '@container': { '(min-width: 261px)': { paddingRight: 12, gap: 12 } },
});
/** The card's own ground. */
export const paper = style({ background: vars.bg });
/** The button's room does not follow its words (「Copy path」 turns into 「Open with」 once the host knows the file), so the name keeps its own. */
export const end = style({
  flex: '0 0 28px', display: 'flex', justifyContent: 'end',
  '@container': { '(min-width: 261px)': { flexBasis: 'auto', minWidth: 96 } },
});
globalStyle(`${footRow} > span:first-child`, { flex: '1 1 0', minWidth: 0 });
globalStyle(`${footRow} > :not(:first-child)`, { pointerEvents: 'auto' });
globalStyle(`${footRow} strong`, {
  display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', overflowWrap: 'anywhere',
  fontSize: vars.typeChromeFontSize, lineHeight: '18px', fontWeight: 500,
});
/** Why it cannot be opened here is read in full: the foot has room for two lines of it under the name. */
globalStyle(`${footRow} small`, {
  display: 'block', overflowWrap: 'anywhere',
  fontSize: vars.typeChromeTinyFontSize, lineHeight: '14px', color: vars.fgMuted, marginTop: 2,
});
globalStyle(`${footRow} strong:not(:last-child)`, { WebkitLineClamp: 1 });
export const videoReference = style([image, { opacity: .28, transform: 'scale(1.14)', filter: 'grayscale(1) blur(8px)' }]);
export const videoArtwork = style({ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' });
export const videoPlay = style([pill, {
  display: 'grid', placeItems: 'center', width: 36, height: 36, padding: 0,
}]);
export const videoDuration = style([pill, {
  position: 'absolute', right: 6, bottom: 6, padding: '0 6px', fontVariantNumeric: 'tabular-nums',
}]);
