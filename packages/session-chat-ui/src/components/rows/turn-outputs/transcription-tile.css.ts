import { keyframes, style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

const write = keyframes({
  from: { transform: 'scaleX(0)' },
  to: { transform: 'scaleX(1)' },
});

const shimmer = keyframes({
  to: { backgroundPosition: '-120% 0' },
});

const reveal = keyframes({
  from: { opacity: 0, transform: 'translateY(4px)' },
  to: { opacity: 1, transform: 'translateY(0)' },
});

export const document = style({
  '@media': {
    '(prefers-reduced-motion: no-preference)': {
      selectors: { '[data-animate] &': { animation: `${reveal} .25s ease-out both` } },
    },
  },
});

export const paper = style({
  background: vars.bg,
  alignContent: 'end',
  justifyItems: 'start',
  padding: 10,
});

export const lines = style({
  position: 'absolute',
  inset: '14px 12px auto',
  display: 'grid',
  gap: 7,
  pointerEvents: 'none',
});

export const line = style({
  height: 5,
  background: `color-mix(in oklab, ${vars.fg} 15%, transparent)`,
  borderRadius: 3,
  transformOrigin: 'left',
  '@media': {
    '(prefers-reduced-motion: no-preference)': {
      animation: `${write} .65s ease-out both`,
    },
  },
});

export const label = style({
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
