import { keyframes, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

const motion = '(prefers-reduced-motion: no-preference) and (forced-colors: none)';
/** One pass of the light and the pause after it, ms. */
export const BEAT = 2400;
const passing = keyframes({ from: { transform: 'translateX(-100%)' }, '60%, 100%': { transform: 'translateX(100%)' } });
const showing = keyframes({ from: { opacity: 0 } });
const ink = (amount: number) => `color-mix(in oklab, ${vars.fg} ${amount}%, transparent)`;

/** The outline of a first screen, cut out of one tint. Only the light inside it moves, so the card around it never does. */
export const wait = style({
  position: 'absolute', inset: 0, overflow: 'hidden', background: ink(8),
  maskSize: 'cover', maskPosition: 'top', maskRepeat: 'no-repeat',
  '@media': {
    [motion]: {
      // A picture that comes at once is not announced.
      animation: `${showing} .2s ease-out .16s both`,
    },
  },
});
/** Alone in what stops off screen: the outline around it would show itself again on every return. */
export const light = style({
  position: 'absolute', inset: 0, display: 'none',
  background: `linear-gradient(100deg, transparent 20%, ${ink(14)} 50%, transparent 80%)`,
  '@media': { [motion]: { display: 'block', animation: `${passing} ${BEAT}ms cubic-bezier(.4,0,.4,1) var(--wait-beat, 0ms) infinite` } },
});

const bar = (x: number, y: number, w: number, h: number, r = Math.min(h / 2, 4)) => `<rect x='${x}' y='${y}' width='${w}' height='${h}' rx='${r}'/>`;
const bars = (x: number, h: number, ...rows: [y: number, w: number][]) => rows.map(([y, w]) => bar(x, y, w, h)).join('');
const outline = (shapes: string) => ({ maskImage: `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 276 156'>${shapes}</svg>`)}")` });
export const outlines = styleVariants({
  page: outline(bar(20, 16, 28, 8) + bar(196, 16, 16, 8) + bar(220, 16, 16, 8) + bar(244, 16, 12, 8)
    + bars(20, 12, [48, 124], [68, 88]) + bars(20, 6, [96, 112], [108, 80]) + bar(20, 128, 48, 16, 8) + bar(164, 48, 92, 96, 8)),
  slides: outline(bar(52, 52, 172, 16) + bar(84, 80, 108, 8) + bar(120, 112, 36, 6)),
  text: outline(bars(40, 12, [20, 116]) + bars(40, 6, [48, 196], [62, 196], [76, 148]) + bars(40, 8, [100, 84]) + bars(40, 6, [120, 196], [134, 172])),
  sheet: outline([20, 46, 72, 98, 124].map((y, row) => bar(20, y, row ? 72 : 48, 8) + [124, 172, 220].map(x => bar(x, y, row ? 24 : 36, 8)).join('')).join('')),
  image: outline("<circle cx='100' cy='54' r='14'/><path d='M52 128 108 76 142 106 172 82 224 128Z'/>"),
});
/** Comes over the outline it was waited for with. One that was there at once is simply there. */
export const arriving = style({
  background: vars.bg1,
  '@media': { [motion]: { animation: `${showing} .28s ease-out both` } },
});
/** The mark that stands for a picture that did not come. */
export const settling = style({ display: 'flex', '@media': { [motion]: { animation: `${showing} .2s ease-out both` } } });
