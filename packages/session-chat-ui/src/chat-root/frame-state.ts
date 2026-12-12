/**
 * The plain per-frame state of ChatRoot: what its frame phases (readPhase, writePhase, commit), the per-frame height
 * coalescing and the scroll helpers read and write between frames.
 *
 * ChatRoot owns the one object of this type (`frame`) and every write to it. Collecting these fields in one object
 * changes no read or write: each was a `let` in ChatRoot's closure, rewritten as `frame.<name>`. Solid signals and
 * accessors (`anchor()`, `state()`, `visible()`) are not here.
 */
import type { ChatState } from '@session-chat/state/chat-state';
import type { LayoutSnapshot } from '@session-chat/state/geometry';

export type FrameState = {
  /** The virtualizer total changed since the last write phase; the write phase copies it into the totalHeight signal. */
  totalDirty: boolean;
  /**
   * Set by onHeightChanged / count-sync whenever geometry changes mid-stream so that a single projectAnchor runs in
   * the write phase instead of one per measured row (the layout-thrash regression fix).
   */
  needsProject: boolean;
  /** Row height deltas waiting for above-viewport scroll compensation (applyAboveCompensation). */
  pendingSizeDeltas: Array<readonly [number, number]>;
  /**
   * Shadow geometry captured at the START of each read phase (before any DOM write). computeVisible/computePin
   * consume these inside the write phase so they never force a layout read in the middle of a write sequence.
   */
  shadowScrollTop: number;
  shadowViewHeight: number;
  /**
   * Last scrollTop we wrote. Seeded to 0; adopted from browser-clamped value after each write so clamped positions
   * are never counted as user movement.
   */
  expectedScrollTop: number;
  /**
   * Sub-pixel remainder of the last above-size compensation that the browser's pixel grid did not store; carried
   * into the next one (see @@@above-compensation).
   */
  aboveResidue: number;
  /** The unit drawn at the top of the viewport in the last write phase: the tail's reference row for the compensation. */
  lastTopUnitIndex: number;
  /** The last frame found the scroller skipped, not drawn (@@@skipped-scroller). */
  skipped: boolean;
  /** Where the last scroll event since the previous read phase found the scroller; null: none came (@@@unannounced-scroll). */
  announcedScrollTop: number | null;
  /**
   * Smooth-scroll suppression: when a smooth-scroll animation is in flight, intermediate scrollTop updates are
   * browser-driven and must not be treated as user input. While `smoothScrolling` is true, readPhase keeps
   * expectedScrollTop in sync and skips intent re-derivation.
   */
  smoothScrolling: boolean;
  smoothScrollTarget: number | undefined;
  /**
   * performance.now() of the last real user scroll or smooth-scroll animation frame. Projection (projectAnchor) is
   * suppressed until SCROLL_SETTLE_MS ms after this timestamp — covering the whole gesture, not just one frame.
   * Initialised to 0 so the first write-phase call (no prior scroll) is settled.
   */
  lastUserScrollAt: number;
  /**
   * The activity the reader just folded while its content-height tween runs: projectAnchor holds the reader's row
   * still through it. Cleared by setAnchor, by a user scroll and by projectAnchor once the lane has closed.
   */
  activityCollapse: { model: ChatState; id: string; itemId: string } | null;
  reachStartFired: boolean;
  /**
   * @@@reach-start-rearm (#2403) — a page shorter than the viewport cannot scroll, so "scrolled away" never re-arms
   * reach-start: the reader would sit above blank space after one page. New rows re-arm it; an empty older page adds
   * none, so an exhausted history stops asking.
   */
  reachStartRows: string;
  /**
   * Cache to avoid emitting onActiveUserMessageVisibilityChange on every frame. `undefined` means "not yet emitted" —
   * forces an emit on the first writePhase and after every model swap.
   */
  lastActiveUserVisible: boolean | undefined;
  /** The previous LayoutSnapshot so commit() can diff field-by-field. */
  lastLayout: LayoutSnapshot | null;
};
