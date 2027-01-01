/**
 * chat-root.css.ts — layout classes for ChatRoot.tsx.
 *
 * Previously all inline Tailwind utilities. Now typed VE style objects.
 * The `contentClass` prop API is preserved — hosts who pass a custom string
 * should now pass a VE class or a raw CSS class string.
 */

import { keyframes, style } from '@vanilla-extract/css';
import { vars } from './styles/theme.css';
import {
  CHAT_CONTENT_GUTTER_PX,
  CHAT_CONTENT_MAX_WIDTH_REM,
  CHAT_CONTENT_MAX_WIDTH_WIDE_REM,
  CHAT_CONTENT_WIDE_BREAKPOINT_REM,
} from './layout-geometry';

/** Max-width of the centered content column — matches user message cards. */
const CONTAINER_WIDTH = `${CHAT_CONTENT_MAX_WIDTH_REM}rem`;
const CONTAINER_WIDTH_WIDE = `${CHAT_CONTENT_MAX_WIDTH_WIDE_REM}rem`;

/**
 * 宽屏档 —— 三处内容列宽度**一起**换档,见 layout-geometry 的 @@@composer-size-invariance。
 *
 * ⚠️ 三处必须同进同退:transcript(消息卡)、hero、composer 槽位。只放宽 composer 的话,
 * 底部那张卡就比它上面的用户消息卡宽出 96px —— 而这条内容列存在的全部意义就是它们对齐。
 */
const WIDE = `screen and (min-width: ${CHAT_CONTENT_WIDE_BREAKPOINT_REM}rem)`;
const widenAtXl = { '@media': { [WIDE]: { maxWidth: CONTAINER_WIDTH_WIDE } } } as const;

/**
 * Horizontal gutter applied to the scroll container and
 * composer slot so the centered content column keeps breathing room from the
 * viewport edge once the viewport is narrower than CONTAINER_WIDTH. A host may set its own
 * (a phone puts messages, composer and header buttons on one edge).
 */
const CONTENT_GUTTER = `var(--chat-content-gutter, ${CHAT_CONTENT_GUTTER_PX}px)`;

/** Outer clip container. */
export const outerClip = style({
  position: 'relative',
  height: '100%',
  width: '100%',
  overflow: 'hidden',
  // Base font so chrome text (headers, tool/thinking/plan rows) inherits the
  // sans font rather than the browser default. Prose/code set font-family
  // explicitly; this only affects elements that rely on inheritance.
  fontFamily: vars.fontSans,
  colorScheme: vars.colorScheme,
});

/** Scroll container — the element ChatRoot attaches its scroll listener to. */
export const scrollContainer = style({
  position: 'relative',
  height: '100%',
  width: '100%',
  overflowX: 'hidden',
  overflowY: 'auto',
  // ChatRoot owns anchoring (its row anchor, rescaled on a width change). The browser's own anchoring would move
  // scrollTop first when a read forces layout before the column's ResizeObserver; ChatRoot then takes that as the
  // reader scrolling and re-anchors them in the old geometry. Nothing is lost: rows are placed from measured heights,
  // so a DOM-only height change inside a row is already a layout bug (images paint as link chips for that reason).
  overflowAnchor: 'none',
  // Reserve a stable gutter so the scrollbar appearing/disappearing does not
  // change contentRect.width, which would trigger prose re-wrap ("flash") and
  // transient height desync ("overlap") on every thinking expand/collapse.
  scrollbarGutter: 'stable',
  // Horizontal breathing room so the centered content column never touches the
  // viewport edge when the viewport is narrower than CONTAINER_WIDTH. Applied on
  // this flow ancestor (not the content column) so the width probe and the
  // absolutely-positioned rows both shrink correctly. The pinned overlay and
  // composer slot carry the same gutter to stay aligned.
  paddingLeft: CONTENT_GUTTER,
  paddingRight: CONTENT_GUTTER,
});

/** `embedded`: a few rows inside another page's column — that column already has its own edge. */
export const scrollContainerEmbedded = style({
  paddingLeft: 0,
  paddingRight: 0,
});

/** Virtualizer canvas — positions all rows absolutely inside this container. */
export const canvas = style({
  position: 'relative',
});

// The three 13px boxes overlap. Only their clips move: the outer ends stay fixed and the middle dot
// slides between its neighbours as they hand off the extra 8px. A scale would stretch the round ends.
const leftDot = 'inset(0 8px 0 0 round 2.5px)';
const rightDot = 'inset(0 0 0 8px round 2.5px)';
const olderPageFlow = (from: string, to: string) => keyframes({
  '0%, 100%': { clipPath: from, opacity: 0.2 },
  '33.333%': { clipPath: 'inset(0 round 2.5px)', opacity: 0.62 },
  '66.667%': { clipPath: to, opacity: 0.2 },
});

/**
 * An older page is on its way: three dots in the padding above the first row, the lit one handing its length on to
 * the next. The box takes no layout space and contains its own layout, so showing, hiding and animating it never
 * moves or re-measures a row.
 */
export const olderPageLoading = style({
  position: 'absolute',
  left: '50%',
  width: 31,
  height: 5,
  marginLeft: -15.5,
  display: 'flex',
  justifyContent: 'center',
  gap: 4,
  contain: 'strict',
  pointerEvents: 'none',
});

export const olderPageLoadingDot = style({
  flex: 'none',
  width: 5,
  height: 5,
  borderRadius: 2.5,
  background: vars.fg,
  opacity: 0.34,
  '@media': {
    '(prefers-reduced-motion: no-preference)': {
      width: 13,
      marginInline: -4,
      animation: `${olderPageFlow(leftDot, leftDot)} 1500ms cubic-bezier(0.45, 0, 0.55, 1) infinite`,
      selectors: {
        '&:nth-child(2)': { animationName: olderPageFlow(rightDot, leftDot), animationDelay: '-1000ms' },
        '&:nth-child(3)': { animationName: olderPageFlow(rightDot, rightDot), animationDelay: '-500ms' },
      },
    },
  },
});

/**
 * Zero-height width probe — carries `contentClass` so it reports the capped
 * content-column width. The width ResizeObserver targets this instead of the
 * virtualizer canvas so it only fires on genuine layout-width changes (viewport
 * resize or gutter toggle), never on canvas height mutations driven by streaming
 * or expand/collapse tween updates.
 */
export const widthProbeClass = style({
  height: 0,
  overflow: 'hidden',
  pointerEvents: 'none',
});

/** The rows' own parent: no box, so each row is still placed against the canvas. */
export const rowsLayer = style({
  display: 'contents',
});

/** Per-unit row wrapper — translates each row to its virtualizer Y position. */
export const unitRowWrapper = style({
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  contain: 'layout paint style',
});

/**
 * Default content centering class.
 * Replaces `mx-auto w-full max-w-2xl` from Tailwind.
 * Hosts can override via the `contentClass` prop.
 */
export const defaultContentClass = style({
  marginLeft: 'auto',
  marginRight: 'auto',
  width: '100%',
  maxWidth: CONTAINER_WIDTH,
  ...widenAtXl,
});

/**
 * Content overlay slot — non-scrolling cover above the transcript/scroll,
 * below the composer. Click-through by default so an empty/transparent overlay
 * never blocks scrolling; host content opts into pointer-events as needed.
 * z-index 15: above the rows in the scroller, below composerSlotClass (20).
 */
export const contentOverlaySlotClass = style({
  position: 'absolute',
  inset: 0,
  zIndex: 15,
  pointerEvents: 'none',
});

/**
 * Composer slot — sticky positioning layer only. Transparent so the scrollbar
 * at the viewport edge remains fully visible.
 */
export const composerSlotClass = style({
  position: 'sticky',
  bottom: 0,
  left: 0,
  right: 0,
  width: '100%',
  zIndex: 20,
  // No backing of its own (owner 2026-10-25: the area reads as empty space, messages scroll past
  // behind it); only the cards inside draw a background. Outside the inner column, pointer and
  // wheel events reach the messages.
  pointerEvents: 'none',
  // Match the scroll container's gutter and its scrollbar track (ChatRoot writes the track's width), so the composer
  // stands on the message column's two edges.
  paddingLeft: CONTENT_GUTTER,
  paddingRight: `calc(${CONTENT_GUTTER} + var(--chat-scrollbar-w, 0px))`,
});

/**
 * Centered composer slot layer used for new/empty conversations. The layer
 * covers the transcript while letting only the hero/composer children receive
 * input, so the host keeps one stable portal target across placements.
 */
export const composerSlotCenteredClass = style({
  position: 'absolute',
  inset: 0,
  zIndex: 20,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  paddingLeft: CONTENT_GUTTER,
  paddingRight: CONTENT_GUTTER,
  pointerEvents: 'none',
});

export const composerSlotAnimatingClass = style({
  transition: 'transform 420ms cubic-bezier(0.16, 1, 0.3, 1)',
});

export const heroSlotClass = style({
  marginBottom: '1rem',
  width: '100%',
  maxWidth: CONTAINER_WIDTH,
  ...widenAtXl,
  pointerEvents: 'auto',
  transition: 'opacity 260ms ease-out, transform 360ms cubic-bezier(0.16, 1, 0.3, 1)',
});

export const heroSlotVisibleClass = style({
  position: 'relative',
  opacity: 1,
  transform: 'translateY(0)',
});

// Only the welcome takes the free space. A tall set of suggestions scrolls
// independently and never pushes the editor off the bottom edge.
export const heroAboveComposerClass = style({
  flex: '1 1 0',
  minHeight: 0,
  display: 'grid',
  alignItems: 'safe center',
  overflowY: 'auto',
  marginBottom: 0,
});

export const heroSlotHiddenClass = style({
  position: 'absolute',
  opacity: 0,
  transform: 'translateY(8px)',
  pointerEvents: 'none',
});

/**
 * Inner centering wrapper inside the composer slot — constrains the composer
 * to the same max-width as the content column so it aligns with user message
 * cards, with an 8px bottom gap. It has no backing: the cards portaled into it draw their own.
 * This is the element exposed as `view.composerSlot` (portal target).
 */
export const composerSlotInnerClass = style({
  marginLeft: 'auto',
  marginRight: 'auto',
  width: '100%',
  maxWidth: CONTAINER_WIDTH,
  ...widenAtXl,
  paddingBottom: '8px',
  pointerEvents: 'auto',
});

export const composerSlotInnerCenteredClass = style({
  paddingBottom: 0,
});
