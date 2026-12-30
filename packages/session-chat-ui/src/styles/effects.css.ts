/**
 * effects.css.ts — ports the @utility effects from the old tokens.css §3.
 *
 * running-text and fade-overlay-top/bottom are typed VE style objects. Components
 * import the class names directly instead of using Tailwind utility strings.
 */

import { style } from '@vanilla-extract/css';
import { vars } from './theme.css';

// ── running text ──────────────────────────────────────────────────────────────

/**
 * 「有名字的动作正在跑」时那段字的墨色:静止的次级墨色。动的只有同一行(或同一轮)的那枚共用字形
 * (@gugu/session-shared/running-glyph);字本身不扫光 —— 一道扫光每个 vsync 都要整窗出一帧。
 */
export const runningText = style({
  color: vars.fgPassive,
  WebkitTextFillColor: vars.fgPassive,
});

/** A painted fade at the top of a nested scroller (process steps); paint only, never intercept selection or scrolling. */
export const viewportTopFade = {
  height: 16,
  pointerEvents: 'none',
  background: 'linear-gradient(to bottom, var(--chat-bg), transparent)',
} as const;

// ── fade-overlay-top ──────────────────────────────────────────────────────────

export const fadeOverlayTop = style({
  background: `linear-gradient(
    to bottom,
    ${vars.bg} 0%,
    color-mix(in oklab, ${vars.bg}, transparent 50%) 40%,
    color-mix(in oklab, ${vars.bg}, transparent 100%) 100%
  )`,
});

// ── fade-overlay-bottom ───────────────────────────────────────────────────────

export const fadeOverlayBottom = style({
  background: `linear-gradient(
    to top,
    ${vars.bg} 0%,
    color-mix(in oklab, ${vars.bg}, transparent 50%) 40%,
    color-mix(in oklab, ${vars.bg}, transparent 100%) 100%
  )`,
});
