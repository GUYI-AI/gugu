import { keyframes, style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

const write = keyframes({
  from: { transform: 'scaleX(0)' },
  to: { transform: 'scaleX(1)' },
});

export const paper = style({
  alignContent: 'end',
  justifyItems: 'start',
  padding: '0 2px 10px',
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
      animation: `${write} .65s ease-out calc(var(--output-delay, 0ms) + var(--paper-line-delay)) both`,
    },
  },
});
