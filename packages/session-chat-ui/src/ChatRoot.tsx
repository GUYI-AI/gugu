/** @jsxImportSource solid-js */
import { toolRunId } from '@session-chat/state/flatten';
import type { CommittedGroups } from './state/committed-groups';
import { retainedActivityRows, trailingActivity } from './state/agent-activity';
import { activityLanes, joinedActivityLanes, type ActivityLane } from './state/activity-lanes';
import { latestViewerInput, resetActivityOnInput } from './state/activity-boundary';
/**
 * ChatRoot — the Solid component that implements the chat transcript renderer.
 *
 * Architecture (ChatContext / ChatState / ChatView split):
 *   - ChatContext is passed as `props.context`: provides theme, shared caches,
 *     measureEpoch, and the Shiki highlighter.
 *   - ChatState is passed as `props.state`: provides transcript, parse caches,
 *     and per-conversation view state (viewState, expandedUserId, scroll anchor,
 *     heightmap). These survive view dispose/recreate (e.g. tab switches).
 *   - ChatRoot owns the virtualizer, frame scheduler, and tween registry.
 *
 * Scheduler hardening (aligned with CodeMirror's measure cycle):
 *   - Created eagerly (before `onMount`) so tween arming never hits a null ref.
 *   - `forceReconcile()` on attach and model swap.
 *
 * Width invalidation (A6 — per-row dirty via fingerprint):
 *   - clearTextMeasure() is NOT called on width change. The per-block fingerprint
 *     (measureEpoch|width|collapsed) already handles width invalidation.
 *   - prepareRichInline is width-independent (intrinsic glyph widths), so it
 *     is retained in SharedCaches without flushing on resize.
 *
 * Composer slot (A7):
 *   - When `composer === 'slot'`, ChatRoot renders a sticky bottom slot inside
 *     outerClip. An internal ResizeObserver drives `padBottom` automatically.
 *   - `controls.composerSlot` exposes the slot HTMLElement so the host can
 *     portal a React composer into it.
 */

import {
  Show,
  batch,
  createEffect,
  createComputed,
  createMemo,
  createRenderEffect,
  createSignal,
  mapArray,
  on,
  onCleanup,
  onMount,
  untrack,
  useContext,
} from 'solid-js';
import { HTML_RENDER_RETAIN_ROW } from '@session-chat/core/markdown/figures';
import { useViewShown } from './view-visibility';
import type { ChatContext } from './chat-context';
import { conversationBackgroundOwner } from './state/conversation-background';
import { ChatTranslationProvider } from './localization';
import { SelfIdentityProvider } from './lib/self-identity';
import { SenderAvatarProvider } from './lib/sender-avatar';
import { AppNameProvider } from './lib/app-name';
import { ChatNameProvider } from './lib/chat-name';
import { CHAT_COMPOSER_EDGE_FADE_PX } from './layout-geometry';
import { itemScrollTarget } from './core/scroll-to-item';
import { collectSubagentRoster } from './lib/subagent-roster';
import type { ChatCommands, ScrollToItemOptions } from './commands';
import { CachesContext } from './components/contexts/CachesContext';
import { CommandsContext } from './components/contexts/CommandsContext';
import { DebugContext } from './components/contexts/debug-context';
import { chatThemeStyle, ThemeContext } from './components/contexts/ThemeContext';
import { TurnStateContext } from './components/contexts/TurnStateContext';
import { createFrameScheduler } from './components/engine/frame-scheduler';
import { createTweenRegistry, type TweenRegistry } from './components/engine/tween-registry';
import { createRowPresence, presentTiers, type Presented } from './components/engine/row-presence';
import { SEGMENTERS, UNIT_REGISTRY } from './components/engine/unit-registry';
import { CONVERSATION_PREVIEW_MAX_H } from './components/engine/row-metrics';
import { UnitRow } from './components/engine/UnitRow';
import { conversationBubbleKey, latestConversationBubbleId } from './components/rows/message/conversation-body';
import type { ChatCaches } from './core/caches';
import type { MeasureCtx } from './core/define';
import { itemBlockInView, keepMounted, overscanRange, sizedRows } from './chat-root/chat-root-geometry';
import type { FrameState } from './chat-root/frame-state';
import { createHeightCoalescer } from './chat-root/height-coalesce';
import { genericEstimate } from './core/layout/generic-estimate';
import { SCROLL_END_EPSILON_PX } from './core/stick-to-bottom';
import { keepUnchangedUnits, unitContainsItem, unitItemIds, unitReservedHeight } from './core/units';
import { Virtualizer } from './core/virtualizer';
import { collectViewportProtection, sameViewportProtection, type ViewportProtection } from './core/viewport-protection';
import type { ChatItem, ChatMessage, TranscriptTurn } from './model';
import type { ChatState, ScrollMode } from './state/chat-state';
import { activeTurnWithInputs, endedDelivery, inputTakenOver, latestVisibleTurnId, startingInsert, withHeldDeliveries, pageRowsMemory, withPageRows, type HeldDeliveryCache } from './state/pending-prompt';
import { isEmptyAgentTurn } from './state/turn-fold';
import { withContinuedActiveTurn } from './state/conversation-segments';
import {
  createGroupPlanCache, displayTurnGroups, flattenTier, lastConversationMessage, projectTier,
  isDeliveredFromAgent,
  makeUnitsView,
  announcedDayKey,
  BACKGROUND_TASKS_ID,
  backgroundTasksView,
} from './state/flatten';
import type { UnitsView } from './state/flatten';
import { segmentCtxFor } from './state/segment-ctx';
import type { LayoutSnapshot } from './state/geometry';
import { sameRange } from './state/geometry';
import {
  canvas,
  composerSlotAnimatingClass,
  composerSlotCenteredClass,
  composerSlotClass,
  composerSlotInnerCenteredClass,
  composerSlotInnerClass,
  contentOverlaySlotClass,
  defaultContentClass,
  heroSlotClass,
  heroAboveComposerClass,
  heroSlotHiddenClass,
  heroSlotVisibleClass,
  outerClip,
  scrollContainer,
  scrollContainerEmbedded,
  unitRowWrapper,
  rowsLayer,
  widthProbeClass,
  olderPageLoading, olderPageLoadingDot,
} from './chat-root.css';
import './chat-fonts.css';

// Centered content column. The scroll container stays full width (so the
// scrollbar sits at the viewport edge) while rows are measured and laid out
// against this capped, centered canvas — matching the desktop composer width.
const DEFAULT_CONTENT_CLASS = defaultContentClass;

// Vertical breathing room added above the first row and below the last row.
const TRANSCRIPT_VERTICAL_PADDING = 32;

// Idle-time prefetch: how many rows beyond the overscan window to pre-measure
// during requestIdleCallback slices. Rows ahead in scroll direction get a
// larger budget; behind get a smaller one.
const PREFETCH_AHEAD = 40;
const PREFETCH_BEHIND = 20;
// Stop the current idle slice if less than this many ms remain (leaves headroom
// for the browser's own idle tasks).
const PREFETCH_MIN_REMAINING_MS = 3;

// onReachStart fires when scrollTop is within this threshold of the canvas top,
// or within OLDER_PAGE_AHEAD_SCREENS viewport heights when that is larger. Debounced: fires once until the reader
// scrolls away or the rendered history changes (#2403).
const REACH_START_THRESHOLD_PX = 200;
// @@@older-pages-ahead-by-screens — how much loaded history is kept above the reader, in screens. A page is a number
// of bytes, not of rows: one page of folded exchanges can add less than a screen. Asking again after each landing
// until this much is above keeps the reader from catching up with the top, whatever a page turns out to hold.
const OLDER_PAGE_AHEAD_SCREENS = 3;

// How long an older-page request may run before the list shows it as loading.
const OLDER_PAGE_LOADING_DELAY_MS = 150;

// Maximum absolute scrollTop delta that can originate from a writeScrollTop
// self-write (sub-pixel / device-pixel rounding). Any delta larger than this
// is classified as a real user scroll and updates lastUserScrollAt.
// Keeping it tight (0.5 px) avoids suppressing short-distance programmatic
// adjustments that should also be treated as self-writes.
const USER_SCROLL_EPSILON = 0.5;

// After a user/smooth scroll, suppress anchor projection until the gesture has
// been quiet this long. Must be comfortably longer than one rAF frame (~16 ms)
// so a momentary hold or an inter-event gap mid-drag does not open the gate
// and let projectAnchor jump the thumb forward. Tunable.
const SCROLL_SETTLE_MS = 120;

export type ComposerPlacement = 'bottom' | 'center' | 'bottom-with-hero';

export type ComposerPlacementOptions = {
  animate?: boolean;
};

function resolveComposerPlacement(
  value: ComposerPlacement | (() => ComposerPlacement) | undefined
): ComposerPlacement {
  return value === undefined ? 'bottom' : typeof value === 'function' ? value() : value;
}

function findLastUserMessageId(turns: readonly TranscriptTurn[]): string | null {
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex--) {
    const turn = turns[turnIndex];
    for (let itemIndex = turn.items.length - 1; itemIndex >= 0; itemIndex--) {
      const item = turn.items[itemIndex];
      // 别的 agent 投递进来的通知不算「人刚发言」—— 它不该把视图拽到底、也不该被钉住
      // (owner 2026-09-06:「更不应该有 stick 效果」)。
      if (item.kind === 'message' && item.role === 'user' && !isDeliveredFromAgent(item)) {
        return item.id;
      }
    }
  }
  return null;
}

// ── EngineControls ────────────────────────────────────────────────────────────

/**
 * Mutable holder populated by ChatRoot.onMount. createChatView creates an
 * instance and passes it to ChatRoot; the ChatView handle methods delegate to
 * it so callers never hold stale closures.
 */
export type EngineControls = {
  scrollToTop(opts?: { behavior?: ScrollBehavior }): void;
  scrollToBottom(opts?: { behavior?: ScrollBehavior }): void;
  scrollToItem(id: string, opts?: ScrollToItemOptions): void;
  loadOlder(turns: TranscriptTurn[]): void;
  /** Toggle collapse for an item by id (for view.toggleCollapsed). */
  toggleCollapsed?(id: string): void;
  /**
   * Reference to the composer slot element. Set by ChatRoot after mount when
   * `composer === 'slot'`. The host portals its React composer into this element.
   */
  composerSlot?: HTMLElement | null;
  /**
   * Reference to the hero slot element rendered above the composer in centered
   * placement. Hosts can portal empty-state copy into this element.
   */
  heroSlot?: HTMLElement | null;
  /**
   * Reference to the content overlay slot element. Set after mount when
   * `contentOverlay` is true. The host portals overlay content into it.
   */
  contentOverlay?: HTMLElement | null;
  /**
   * Declaratively set scroll intent; ChatRoot projects it immediately.
   * Wired by onMount; safe to call from outside the Solid reactive context.
   */
  setScrollMode?(mode: ScrollMode): void;
  reconcileNow?(): void;
  /** Move the library-owned composer slot between supported placements. */
  setComposerPlacement?(placement: ComposerPlacement, opts?: ComposerPlacementOptions): void;
  /**
   * Called once at the end of ChatRoot's onMount, after all controls and
   * composerSlot are wired. Used by createChatView to fire onViewMounted.
   */
  onMounted?(): void;
};

// ── ChatRootProps ─────────────────────────────────────────────────────────────

type ChatRootProps = {
  /** Global services: theme, shared caches, measureEpoch, highlighter. */
  context: ChatContext;
  /**
   * Per-conversation state: transcript + parse caches.
   * Accepts either a plain ChatState or a reactive accessor `() => ChatState`
   * (provided by createChatView for the setModel path).
   */
  state: ChatState | (() => ChatState);
  stickToBottom?: boolean;
  /** Extra classes for the full-width scroll container. */
  class?: string;
  /**
   * Classes for the centered content column. Defaults to a max-width column.
   * Rows are measured against this element's width, not the scroll container.
   */
  contentClass?: string;
  /**
   * Enable the layout-boundary debug overlay on every block and row.
   */
  debug?: boolean;
  /**
   * Vertical padding reserved at the top of the canvas (px). Baked into the
   * virtualizer coordinate space — not CSS padding — so scroll math stays exact.
   * Accepts a static number or a reactive accessor.
   */
  padTop?: number | (() => number);
  /**
   * Vertical padding reserved at the bottom of the canvas (px). The last row
   * rests above this space, keeping content clear of a floating composer.
   * When `composer === 'slot'` this is driven automatically by the slot's
   * ResizeObserver; pass a static value only for non-slot hosts.
   * Accepts a static number or a reactive accessor.
   */
  padBottom?: number | (() => number);
  /**
   * Reactive accessor returning the current ChatCommands. Provided by
   * createChatView via a signal so setCommands can update them without remounting.
   */
  commands?: () => ChatCommands;
  /** Fired when the user scrolls near the top and the engine has run out of history. */
  /** Fires near the top of the loaded history. Return the page request to show it as loading until it settles. */
  onReachStart?: () => void | Promise<unknown>;
  /** Fired when the "at bottom" sticky state changes. */
  onAtBottomChange?: (atBottom: boolean) => void;
  /**
   * Fired when the latest user message's viewport visibility changes.
   * `true`  = the message body (or any part of it) intersects the viewport.
   * `false` = the message has scrolled fully out of view in either direction.
   * Useful for gating a scroll-to-bottom affordance on the most semantically
   * meaningful scroll position rather than the generic at-bottom threshold.
   */
  onActiveUserMessageVisibilityChange?: (visible: boolean) => void;
  /**
   * Mutable holder that ChatRoot.onMount populates with imperative scroll
   * methods and the composer slot reference.
   */
  controls?: EngineControls;
  /**
   * Controls whether ChatRoot renders an internal composer slot.
   * - `'slot'`: render a sticky bottom slot; internal ResizeObserver drives padBottom.
   * - `'none'` (default): no slot; host controls padBottom externally.
   */
  composer?: 'slot' | 'none';
  /**
   * Initial or reactive composer placement when `composer === 'slot'`.
   * Defaults to `'bottom'`.
   */
  composerPlacement?: ComposerPlacement | (() => ComposerPlacement);
  /**
   * When true, render an absolutely-positioned overlay slot above the
   * transcript/scroll but below the composer (z-index 15). Hosts portal
   * loading/empty/disabled states into `controls.contentOverlay`.
   */
  contentOverlay?: boolean;
  /**
   * A few rows drawn inside another page (the phone's thinking row and delivery card), not a page of its own:
   * no page gutter on the sides and no page padding above and below. Those belong to a transcript that is
   * the page; carried into a host's column they show up as an extra indent and blank bands around each row
   * (2026-10-02 phone: 16px gutter + 32px above + 32px below every embedded row).
   */
  embedded?: boolean;
};

// ── ChatRoot ──────────────────────────────────────────────────────────────────

/**
 * @@@rows-keep-their-node - places row elements in `next` order inside `parent` without moving a row that stays, unless
 * the order of the staying rows itself changed. Rows are positioned by transform, so DOM order is only reading and
 * selection order; but a node that is moved (removed and inserted again) drops a selection inside it. A keyed list
 * diff that minimizes operations may still move a staying row to make room for new neighbours: a new row in front of
 * a pending input replaced the input's node and inserted it again.
 */
function placeRowsInOrder(parent: Element, placed: readonly Element[], next: readonly Element[]): Element[] {
  const keep = new Set(next);
  for (const el of placed) if (!keep.has(el)) el.remove();
  const staying = placed.filter((el) => keep.has(el));
  const done = new Set<Element>();
  let k = 0;
  for (const el of next) {
    while (k < staying.length && done.has(staying[k])) k++;
    if (staying[k] === el) { k++; continue; }
    parent.insertBefore(el, staying[k] ?? null);
    done.add(el);
  }
  return [...next];
}

/** Renders one element per id (kept while the id stays in `ids`) and places them with placeRowsInOrder. */
function OrderedRows(props: { ids: () => readonly string[]; render: (id: string) => HTMLDivElement }) {
  const rows = mapArray(props.ids, (id) => props.render(id));
  const layer = (<div data-chat-rows class={rowsLayer} />) as HTMLDivElement;
  let placed: Element[] = [];
  createRenderEffect(() => { placed = placeRowsInOrder(layer, placed, rows()); });
  return layer;
}

export function ChatRoot(props: ChatRootProps) {
  const viewShown = useViewShown();
  // Normalize state prop to an accessor so ChatRoot is reactive when the host
  // swaps models via view.setModel(). Plain ChatState objects (the common path)
  // are wrapped in a stable closure that never changes its value.
  const state: () => ChatState =
    typeof props.state === 'function' ? props.state : () => props.state as ChatState;
  const heldDeliveryCache: HeldDeliveryCache = new WeakMap();
  const pageRows = pageRowsMemory();
  const projectedInputs = createMemo(() => {
    const s = state();
    const projected = withPageRows(withHeldDeliveries(s.transcript.state.committedTurns, s.transcript.state.activeTurnSnapshot,
      props.context.deliveryFailure, heldDeliveryCache), s.session.state.pendingMessages, pageRows);
    // A running turn that continues the last one renders together with it (#2587).
    return props.context.theme.layout.agentConversation ? withContinuedActiveTurn(projected) : projected;
  });
  const projectedCommitted = createMemo(() => projectedInputs().committed, undefined,
    { equals: (a, b) => a.length === b.length && a.every((turn, index) => turn === b[index]) });

  // Assemble the full ChatCaches bundle from context (shared) + state (parse).
  // Leaf components (the html block, Diff.tsx) consume this via useCaches().
  // Memo so it recomputes when the model swaps (new parseCaches).
  const caches = createMemo<ChatCaches>(() => ({
    ...props.context.sharedCaches,
    ...state().parseCaches,
  }));

  // CSS vars — set once at creation time (color changes are CSS-variable themed).
  // The theme is read reactively: `ChatContext.setLayout` swaps it and bumps measureEpoch (#4874).
  const scrollElStyle = chatThemeStyle(props.context.theme);
  const theme = () => props.context.theme;
  const contentClass = () => props.contentClass ?? DEFAULT_CONTENT_CLASS;
  const commands = () => ({
    ...props.commands?.(),
  });
  const editingMessage = () => commands().editingMessage;
  const [composerPlacement, setComposerPlacementSignal] = createSignal<ComposerPlacement>(
    resolveComposerPlacement(props.composerPlacement)
  );
  const [composerAnimating, setComposerAnimating] = createSignal(false);
  const effectiveComposerPlacement = () =>
    props.composer === 'slot' ? composerPlacement() : 'bottom';

  const pagePadding = () => (props.embedded ? 0 : TRANSCRIPT_VERTICAL_PADDING);
  const padTop = () => {
    const v = props.padTop;
    return (v === undefined ? 0 : typeof v === 'function' ? v() : v) + pagePadding();
  };

  // padBottom signal: either driven by the composer slot ResizeObserver (when
  // composer === 'slot') or by the external padBottom prop.
  // TRANSCRIPT_VERTICAL_PADDING is added on both paths so there is always
  // 32px of breathing room below the last row. Slot hosts also reserve the
  // painted edge fade, so the last line remains fully readable above it.
  const [slotPadBottom, setSlotPadBottom] = createSignal(0);
  const padBottom = () => {
    if (props.composer === 'slot') return slotPadBottom() + pagePadding()
      + (effectiveComposerPlacement() === 'bottom' ? CHAT_COMPOSER_EDGE_FADE_PX : 0);
    const v = props.padBottom;
    return (v === undefined ? 0 : typeof v === 'function' ? v() : v) + pagePadding();
  };

  const inheritedDebug = useContext(DebugContext);
  const debugValue = () => props.debug ?? inheritedDebug();

  // View state — owned by ChatState so it persists across view remounts.
  // All three are accessor functions so they always target the CURRENT model.
  const viewState = () => state().viewState;
  const expandedUserId = () => state().expandedUserId.get();
  const setExpandedUserId = (id: string | null) => state().expandedUserId.set(id);

  let scrollEl: HTMLDivElement | undefined;
  let canvasEl: HTMLDivElement | undefined;
  let outerEl: HTMLDivElement | undefined;
  // Zero-height probe that carries contentClass; the width ResizeObserver
  // targets this so it only fires on genuine layout-width changes.
  let widthProbeEl: HTMLDivElement | undefined;
  let composerSlotLayerEl: HTMLDivElement | undefined;
  let heroSlotEl: HTMLElement | undefined;
  let composerSlotEl: HTMLElement | undefined;
  let contentOverlaySlotEl: HTMLElement | undefined;
  const virt = new Virtualizer();
  // Visible row wrapper elements keyed by unit id: a row follows its unit when units above it come or go.
  const rowEls = new Map<string, HTMLDivElement>();

  const [totalHeight, setTotalHeight] = createSignal(0);
  const [scrollVelocity, setScrollVelocity] = createSignal(0);
  const [viewHeight, setViewHeight] = createSignal(600);
  const [containerWidth, setContainerWidth] = createSignal(0);

  // @@@width-keeps-the-reading-spot — an anchor is a row plus pixels into it. New width rewraps that row, so the same pixels
  // are a different part of it; a long reply makes that many sections. The spot is the same share of the row.
  const setColumnWidth = (width: number) => {
    if (width === containerWidth()) return;
    const m = anchor();
    const i = m.kind === 'anchor' && m.edge === 'top' ? unitIndexOf(m.itemId, m.edge) : -1;
    if (m.kind !== 'anchor' || i < 0) return void setContainerWidth(width);
    const before = virt.size(i);
    setContainerWidth(width);
    measureUnitAt(i);
    if (before > 0 && virt.size(i) !== before) setAnchor({ ...m, offset: (m.offset * virt.size(i)) / before });
  };
  // `boxWidth` / `boxHeight`: the size a ResizeObserver delivered. Reading the box instead would lay the page out again
  // after whatever an earlier observer in the same delivery wrote (the rows re-measured at a new width).
  const updateContentColumnGeometry = (boxWidth?: number) => {
    const width = boxWidth ?? widthProbeEl?.getBoundingClientRect().width ?? 0;
    if (width > 0) setColumnWidth(width);
    if (scrollEl) composerSlotLayerEl?.style.setProperty('--chat-scrollbar-w', `${scrollEl.offsetWidth - scrollEl.clientWidth}px`);
  };

  const updateSlotPadBottom = (boxHeight?: number) => {
    const height = props.composer !== 'slot' || effectiveComposerPlacement() === 'center' ? 0 : boxHeight ?? composerSlotEl?.getBoundingClientRect().height ?? 0;
    setSlotPadBottom(height);
    // The composer layer's height for a host's CSS: a host whose surface shows through (no painted fades) masks the
    // scroller off where the layer begins. On the scroller, which is what reads it, and registered not inherited
    // (desktop tokens.css): inherited from the root it restyled the whole transcript on every change of the composer's height.
    scrollEl?.style.setProperty('--chat-composer-slot-h', `${height}px`);
  };

  const setComposerPlacement = (
    placement: ComposerPlacement,
    opts: ComposerPlacementOptions = {}
  ) => {
    if (props.composer !== 'slot') {
      setComposerPlacementSignal(placement);
      setSlotPadBottom(0);
      return;
    }

    const current = untrack(composerPlacement);
    if (current === placement) {
      updateSlotPadBottom();
      return;
    }

    const first = composerSlotEl?.getBoundingClientRect();
    setComposerPlacementSignal(placement);
    updateSlotPadBottom();

    if (!opts.animate || !composerSlotLayerEl || !composerSlotEl || !first) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const last = composerSlotEl.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

    const layer = composerSlotLayerEl;
    setComposerAnimating(false);
    layer.style.transition = 'none';
    layer.style.transform = `translate(${dx}px, ${dy}px)`;
    // Force layout so the inverted transform is committed before animating home.
    void layer.offsetHeight;
    layer.style.transition = '';
    setComposerAnimating(true);

    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      layer.removeEventListener('transitionend', cleanup);
      layer.style.transform = '';
      setComposerAnimating(false);
    };

    layer.addEventListener('transitionend', cleanup);
    window.setTimeout(cleanup, 560);
    requestAnimationFrame(() => {
      layer.style.transform = '';
    });
  };

  // measureEpoch comes from ChatContext so all views share one epoch signal.
  // When fonts load, ChatContext bumps it and all views re-measure.
  const measureEpoch = props.context.measureEpoch;

  createEffect(() => {
    if (typeof props.composerPlacement !== 'function') return;
    const next = props.composerPlacement();
    if (next !== composerPlacement()) {
      setComposerPlacement(next, { animate: false });
    }
  });

  createEffect(() => {
    effectiveComposerPlacement();
    updateSlotPadBottom();
  });

  const refreshTotal = () => {
    setTotalHeight(virt.total());
  };

  // Scroll geometry depends on measured content, not turn lifecycle.
  const contentH = () => totalHeight() + padTop() + padBottom();
  const maxScrollTop = () => Math.max(0, contentH() - viewHeight());

  // ── Flat unit view (two-tier, incremental) ────────────────────────────────
  // Identity changes only once per new turn, not for every streamed update.
  const latestTurnId = createMemo(() => latestVisibleTurnId(state().transcript.state.activeTurnSnapshot,
    state().transcript.state.committedTurns, state().session.state.pendingPrompt, state().session.state.pendingMessages));
  // Only an empty acknowledgement's visibility depends on which turn is latest.
  // An ordinary pending input must not rebuild/re-measure every committed bubble.
  // Keep a stable non-matching id while none of those acknowledgements is latest;
  // undefined would make flattenTier fall back to the committed tail instead.
  const committedLatestTurnId = createMemo(() => {
    const id = latestTurnId();
    return projectedCommitted().some(turn => turn.id === id && isEmptyAgentTurn(turn)) ? id : '';
  });
  const segmentCtx = (active = false) => segmentCtxFor(props.context, state(), caches(), active,
    active ? latestTurnId() : committedLatestTurnId());

  let itemScrollGeneration = 0;
  // The plain per-frame state (chat-root/frame-state.ts, one field per former `let`). Declared here, before the
  // committed-tier computation below, which clears `frame.pendingSizeDeltas` on its first, synchronous run.
  const frame: FrameState = {
    totalDirty: false,
    needsProject: false,
    pendingSizeDeltas: [],
    shadowScrollTop: 0,
    shadowViewHeight: 600,
    expectedScrollTop: 0,
    aboveResidue: 0,
    lastTopUnitIndex: -1,
    skipped: false,
    announcedScrollTop: null,
    smoothScrolling: false,
    smoothScrollTarget: undefined,
    lastUserScrollAt: 0,
    activityCollapse: null,
    reachStartFired: false,
    reachStartRows: '',
    lastActiveUserVisible: undefined,
    lastLayout: null,
  };
  onCleanup(() => { itemScrollGeneration++; });
  // Each group records which entries in this immutable snapshot selected its rows.
  const committedFolds = createMemo(() => viewState().snapshot());

  /**
   * One build of the committed tier, derived from the previous build.
   *
   * `units` is the committed prefix of `units()`. `indexById` maps an itemId to
   * the index of its FIRST committed unit (active-tier items are handled by a
   * small scan in firstUnitIndexOf, the active turn is always short).
   * `dayKey` is the calendar day the tier last announced — the `prevDayKey` seed for the
   * active tier, like the prevKind seam: without it every new active turn would
   * re-announce a day separator that is already on screen.
   * `reseed` marks a rebuild that moved units between numeric slots: their
   * measured heights must be kept by identity before the virtualizer is reseeded.
   */
  type CommittedBuild = {
    state: ChatState;
    groups: CommittedGroups;
    units: ReturnType<typeof flattenTier>;
    indexById: ReadonlyMap<string, number>;
    dayKey: string | undefined;
  };

  const planCache = createMemo(() => {
    state();
    props.context.theme.layout;
    return createGroupPlanCache();
  });
  const committedGroups = createMemo(() => displayTurnGroups(projectedCommitted(), {
    active: false, settled: true, latestTurnId: committedLatestTurnId(),
    agentConversation: props.context.theme.layout?.agentConversation,
  }, planCache()));

  function indexCommittedUnits(units: CommittedBuild['units'], index: Map<string, number>, base = 0): void {
    units.forEach((unit, offset) => {
      for (const id of unitItemIds(unit)) if (!index.has(id)) index.set(id, base + offset);
    });
  }

  // @@@committed-tier-same-pass (#2296): both tiers derive in the same batch so committing cannot unmount the same row.
  // The computation below owns all writes to the virtualizer and heightmap.
  const committedBuild = createMemo<CommittedBuild | undefined>((previous) => {
    const s = state();
    const ctx = { ...segmentCtx(false), settled: true };
    const prev = previous?.state === s ? previous : undefined;
    const groups: CommittedGroups = new Map();
    const prevUnits = prev?.units ?? [];
    const units = retainedActivityRows(prevUnits, projectTier(committedGroups(), ctx, SEGMENTERS, UNIT_REGISTRY, {}, undefined,
      { previous: prev?.groups ?? new Map(), next: groups, folds: committedFolds() }));
    const indexById = new Map<string, number>();
    indexCommittedUnits(units, indexById);
    return {
      state: s, groups, units, indexById,
      dayKey: announcedDayKey(units),
    };
  });

  // ── Older page in flight ───────────────────────────────────────────────────
  // The host's page request, as returned by onReachStart. A request that settles within OLDER_PAGE_LOADING_DELAY_MS
  // (a local read) shows nothing: dots that flash for a frame or two are noise.
  // Holds the model the request was made for: a view that swaps to another conversation does not show the dots there.
  const [olderPageLoadingFor, setOlderPageLoadingFor] = createSignal<ChatState | null>(null);
  let olderPageRequest: Promise<unknown> | null = null;
  let olderPageTimer: ReturnType<typeof setTimeout> | undefined;
  const showOlderPageLoading = (request: void | Promise<unknown>) => {
    if (!(request instanceof Promise)) return;
    const model = state();
    olderPageRequest = request;
    clearTimeout(olderPageTimer);
    olderPageTimer = setTimeout(() => { if (olderPageRequest === request) setOlderPageLoadingFor(model); }, OLDER_PAGE_LOADING_DELAY_MS);
    const settle = () => {
      if (olderPageRequest !== request) return;
      olderPageRequest = null;
      clearTimeout(olderPageTimer);
      setOlderPageLoadingFor(null);
    };
    request.then(settle, settle);
  };
  onCleanup(() => { olderPageRequest = null; clearTimeout(olderPageTimer); });

  // @@@rebuild-moves-with-reader — where the reader's row sat before a reseeding rebuild. The count-sync effect moves
  // the scroll offset by as much as that row moved, in the same synchronous update. Leaving it to the next frame's
  // projection is not enough: a reader still scrolling when the page lands has an unread scroll delta, and the read
  // phase would take the anchor again from the old offset in the new geometry, a whole page away.
  let rebuiltUnder: { itemId: string; top: number } | null = null;

  // @@@anchor-outlives-its-row — the reading anchor names the row at the top of the viewport, and a rebuild can take
  // that row away while everything the reader sees stays: the day line above the first loaded turn moves up to an
  // older turn of the same day when a page lands above it; a fold run is keyed again. An anchor without its row
  // projects nothing, so the scroll offset stays where it was and the older page is drawn in place of what was being
  // read. The outgoing geometry is still in the virtualizer here: hand the anchor to the nearest row that survives,
  // at the same scroll position.
  function keepReadingAnchor(previous: CommittedBuild, build: CommittedBuild): void {
    const m = untrack(anchor);
    if (m.kind !== 'anchor' || build.indexById.has(m.itemId)) return;
    const from = previous.indexById.get(m.itemId);
    if (from === undefined) return;
    let last = from;
    while (previous.units.at(last + 1)?.itemId === m.itemId) last++;
    const survives = (i: number) => build.indexById.has(previous.units[i].itemId);
    let to = last + 1;
    while (to < previous.units.length && !survives(to)) to++;
    if (to >= previous.units.length) {
      to = from - 1;
      while (to >= 0 && !survives(to)) to--;
      if (to < 0) return;
    }
    const position = m.edge === 'top'
      ? virt.top(from) + m.offset
      : virt.top(last) + virt.size(last) - viewHeight() + padBottom() - padTop() + m.offset;
    setAnchor({ kind: 'anchor', itemId: previous.units[to]!.itemId, edge: 'top', offset: position - virt.top(to) });
  }

  /**
   * 还在跑的后台任务挂在哪(owner 2026-10-27 原型:后台那一句与「执行中」同一行)。
   *
   * 列表末尾那条 agent 回复带着过程行 ⇒ 挂在它的过程行上(返回它的 itemId);末尾不是这样一条(人刚说完话、
   * 还没有任何回复、旧样式没有过程行)⇒ 单独一行贴在列表最后(`BACKGROUND_TASKS_ID`)。
   * 往回找时跳过日界行与「此刻的状态」那一行;这一档空着(轮早就收口了)就到已提交那一档的末尾去找。
   */
  const backgroundOwnerIn = (us: ReturnType<typeof flattenTier>): string | null | undefined => {
    if (theme().layout.agentConversation) return conversationBackgroundOwner(us);
    for (let i = us.length - 1; i >= 0; i--) {
      const u = us[i];
      if (u.kind === 'day-separator' || u.kind === 'session-condition' || u.kind === 'background-tasks') continue;
      if (u.kind === 'message') {
        const m = u.data as ChatMessage;
        if (m.role === 'assistant' && m.conversationProcess) return u.itemId;
        // 一轮末尾是气泡、过程行在它上面那一行(对话布局拆成头 + 气泡)⇒ 后台照旧挂在那条过程行上。
        if (m.role === 'assistant' && m.conversationPart === 'body' && m.conversationHead) return m.conversationHead;
      }
      return null;
    }
    return undefined;
  };

  const activeLayoutNow = () => {
    const settledUnits = () => committedBuild()!.units;
    const at = projectedInputs().active;
    const pendingPrompt = state().session.state.pendingPrompt;
    const pendingMessages = projectedInputs().waiting;
    // ⚠️ 有「当前状态」要说时这一档不能空手返回 —— 那一行就贴在这一档的末尾。
    // 没有活动轮也没有待发提示时，它是这一档**唯一**的一行（会话起不来时正是这种情形）。
    const condition = state().session.state.condition;
    const sessions = state().session.state.backgroundTasks;
    const background = sessions.commands.length > 0 || sessions.subagents.length > 0;
    const prevKind =
      settledUnits().length > 0
        ? settledUnits()[settledUnits().length - 1].kind
        : undefined;
    const build = (withBackground: boolean) => {
      const full = segmentCtx(true);
      const ctx = withBackground ? full : { ...full, backgroundTasks: () => null };
      const activeTurn = activeTurnWithInputs(at, pendingPrompt, pendingMessages, state().transcript.state.committedTurns)
        ?? (state().session.state.turnStarting ? startingInsert(projectedCommitted().at(-1)) : null);
      if (!activeTurn) {
        if (!condition && !withBackground) return [] as ReturnType<typeof flattenTier>;
        return flattenTier([], ctx, SEGMENTERS, UNIT_REGISTRY, prevKind, committedBuild()!.dayKey, lastConversationMessage(settledUnits()), trailingActivity(settledUnits()), settledUnits().at(-1));
      }
      // An incoming delivery the host settled as failed or unknown is not here: it is a committed turn at its send time.
      // Reserve the same process row from send to startup: adding it at acknowledgement scrolls a long transcript.
      const pending = [...(pendingPrompt ? [pendingPrompt] : []), ...pendingMessages];
      const failedPending = !at && pending.length > 0 && pending.every(input => input.stopped || input.delivery?.state === 'waiting' || input.delivery?.state === 'awaiting-choice' || endedDelivery(input));
      const body = flattenTier([activeTurn], failedPending ? { ...ctx, active: false } : ctx, SEGMENTERS, UNIT_REGISTRY, prevKind, committedBuild()!.dayKey, lastConversationMessage(settledUnits()), trailingActivity(settledUnits()), settledUnits().at(-1));
      // A held input has no running process row, but it cannot hide the host's compression/stop/failure state.
      if (!failedPending) return body;
      return [...body, ...flattenTier([], ctx, SEGMENTERS, UNIT_REGISTRY, body.at(-1)?.kind ?? prevKind, committedBuild()!.dayKey, lastConversationMessage(body), trailingActivity(body), body.at(-1))];
    };
    const units = build(false);
    if (!background) return { units, backgroundOwner: null as string | null };
    // ⚠️ 不能写 `??`:这一档末尾是别的行(人刚说了话)返回的是 null,它的意思是「别挂」,❌ 接着去已提交那一档找。
    const activeOwner = backgroundOwnerIn(units);
    const owner = activeOwner === undefined ? backgroundOwnerIn(settledUnits()) ?? null : activeOwner;
    if (owner) return { units, backgroundOwner: owner as string | null };
    // 没有可挂的过程行:后台单独一行贴在最后(轮早就收口了、命令还在跑,这一档也不能空手返回)。
    return { units: build(true), backgroundOwner: BACKGROUND_TASKS_ID as string | null };
  };
  // Unchanged units of the running turn keep last tick's objects (@@@stable-active-units).
  const activeLayout = createMemo<ReturnType<typeof activeLayoutNow>>((previous) => {
    const next = activeLayoutNow();
    return { ...next, units: keepUnchangedUnits(previous?.units ?? [], next.units) };
  });

  // ── Rows coming and going (@@@row-presence) ───────────────────────────────
  // Assigned below, once the virtualizer's writers exist. A first build compares nothing and asks nothing of it.
  let tweens: TweenRegistry | undefined = undefined;
  const drawn = (id: string) => {
    const height = tweens?.heightOf(id) ?? 0;
    return height > 0 || tweens?.animating(id) ? height : undefined;
  };
  const [closed, setClosed] = createSignal(0);
  const presented = createMemo<{ tiers: Presented; build: CommittedBuild; reseed: boolean }>((previous) => {
    closed();
    const build = committedBuild()!, active = activeLayout().units;
    // A view nobody sees, or another conversation, takes its rows as they are.
    const before = previous?.build.state === build.state && viewShown() ? previous : undefined;
    const tiers = untrack(() => presentTiers(before?.tiers, { committed: build.units, active }, drawn));
    const last = previous?.build;
    if (last && last.state === build.state && last.units === tiers.committed) return { tiers, build: last, reseed: false };
    let shownCommitted = build;
    if (tiers.committed !== build.units) {
      // A row on its way out answers for its item only when nothing else does.
      const indexById = new Map<string, number>();
      indexCommittedUnits(tiers.committed.map(unit => unit.leaving ? { ...unit, itemId: '', children: undefined } : unit), indexById);
      shownCommitted = { ...build, units: tiers.committed, indexById };
    }
    // Folding, prepending and tail replacement can all move units between numeric slots.
    const reseed = !!last && last.units.some((unit, index) => tiers.committed[index]?.id !== unit.id);
    return { tiers, build: shownCommitted, reseed };
  });
  const claimEntrance = (id: string) => {
    const { entering } = untrack(presented).tiers, from = entering.get(id);
    entering.delete(id);
    return from;
  };
  const shownBuild = createMemo(() => presented().build);
  const committedUnits = () => shownBuild().units;
  const activeUnits = () => presented().tiers.active;

  // ── Committed tier: virtualizer / heightmap side effects ───────────────────
  // A computation, not an effect: it runs in the same synchronous update as the
  // memo above, before any render effect mounts or places a row, and before the
  // count-sync effect seeds the virtualizer from the new units(). The outgoing
  // build is still at hand as `previous`, so heights are snapshotted against
  // the unit ids they were measured for:
  //  - model swap: snapshot the outgoing model's heights, then reset the
  //    virtualizer (@@@swap-reseeds-virt (#6578) — setCount keeps existing rows:
  //    without this the incoming model inherits the outgoing one's row heights);
  //  - reseeding rebuild: preserve measured heights by identity before reseeding.
  createComputed(on(shownBuild, (build, previous) => {
    if (!build) return;
    if (previous?.state === build.state && !untrack(presented).reseed) return;
    if (previous?.state !== build.state) itemScrollGeneration++;
    else {
      keepReadingAnchor(previous, build);
      const m = untrack(anchor);
      let at = m.kind === 'anchor' && build.indexById.has(m.itemId) ? previous.indexById.get(m.itemId) : undefined;
      // A reader at the tail, or reading the live turn, is below every committed row: they move with the last one.
      if (at === undefined) {
        at = previous.units.length - 1;
        while (at >= 0 && !build.indexById.has(previous.units[at]!.itemId)) at--;
      }
      // A collapse in flight projects its shrinking geometry and the viewport together (see applyAboveCompensation).
      const collapsing = frame.activityCollapse?.model === build.state && m.kind === 'anchor' && frame.activityCollapse.itemId === m.itemId;
      rebuiltUnder = at >= 0 && !collapsing ? { itemId: previous.units[at]!.itemId, top: virt.top(at) } : null;
    }
    if (previous) snapshotInto(previous.state, previous.units);
    virt.setCount(0, () => 0);
    frame.pendingSizeDeltas = [];
  }));

  /**
   * 量高要知道的那一份:后台挂在哪条回复上、挂的是什么、单子开着没有。挂在回复上时那条回复照它多量出单子的高度
   * (与 `finalReplyId` 同一路:由这里算,行里只比对)。单独成行时这一份为 null —— 那一行自己的条目里就带着。
   */
  const backgroundAttachment = createMemo<MeasureCtx['background']>(() => {
    const owner = activeLayout().backgroundOwner;
    if (!owner || owner === BACKGROUND_TASKS_ID) return null;
    const sessions = state().session.state.backgroundTasks;
    const view = backgroundTasksView(sessions, (id) => viewState().isCollapsed(id));
    return { ownerId: owner, commands: view.commands, subagents: view.subagents, expanded: view.expanded };
  });

  // A history seed is not a receipt: one read before the input's record is written holds nothing, and dropping the
  // input then leaves the page empty until the next read. It leaves when the seeded history holds it.
  createEffect(() => {
    const s = state();
    const pendingPrompt = s.session.state.pendingPrompt;
    const committedTurns = s.transcript.state.committedTurns;
    const hasActiveTurn = s.transcript.state.activeTurnSnapshot !== null;
    if (pendingPrompt && (pendingPrompt.delivery
      ? inputTakenOver(pendingPrompt.id, [...committedTurns, ...(s.transcript.state.activeTurnSnapshot ? [s.transcript.state.activeTurnSnapshot] : [])])
      : hasActiveTurn || (!pendingPrompt.held && inputTakenOver(pendingPrompt.id, committedTurns)))) {
      s.session.setPendingPrompt(null);
    }
  });

  const units = createMemo<UnitsView>(() => {
    shownBuild();
    return makeUnitsView(committedUnits(), activeUnits());
  });

  const committedActivityLanes = createMemo(() => { return activityLanes(committedUnits()); });
  const activityLaneRanges = createMemo(() => joinedActivityLanes(committedActivityLanes(), activeUnits(), committedUnits().length));
  /** What folding an exchange takes away: its rows, ❌ the ones pinned on screen (a reply's outputs). */
  const foldedHeight = (lane: ActivityLane) => {
    let height = 0;
    for (let index = lane.index + 1; index < lane.end; index++) if (!units().at(index)?.activityPinned) height += virt.size(index);
    return height;
  };

  const [hoveredUtterance, setHoveredUtterance] = createSignal<string>();
  const utteranceAt = (target: EventTarget | null) => target instanceof Element && outerEl?.contains(target)
    ? target.closest<HTMLElement>('[data-conversation-utterance]')?.dataset.conversationUtterance : undefined;
  const latestConversationMessageId = createMemo(() => latestConversationBubbleId(units(), { theme: theme() }));
  const pendingBubbleMeasures = new Set<string>();

  /**
   * 「跑完后的最后一条回复」—— 整个转录里唯一带页脚(复制按钮)的那条(#4981)。
   *
   * 会话还在忙(在流式、等后台子智能体、agent 自发的 cycle 没收口)就没有最终回复:
   * 那时每一段都只是临时片段。忙不忙读的是 runtime 投影的 `isGenerating`,与停止键
   * 亮不亮同源 —— ❌ 不拿「有没有活动轮」自己猜:等后台子智能体那会儿活动轮是空的,
   * 中途那条汇报就会被当成最终回复给上页脚,子智能体一回来又收掉,页面一跳一跳。
   *
   * 还有两条(owner 2026-09-06 截图:「派出」底下出了复制按钮,「这不是在过程中吗」):
   *   · 面板上还有在跑的后台子智能体 ⇒ 没有最终回复,哪怕 runtime 已经说不忙了 ——
   *     花名册与面板那张卡同源,卡还在,人就还在等;
   *   · 最终回复必须是**最后一行**:它后面再吊着任何过程行(子智能体跑完的通知、后续的
   *     工具调用)都说明事情还没完;最后一条消息若是用户的(问完 agent 没答)也没有。
   *     日界行这种装饰不算行。
   */
  const finalReplyId = createMemo<string | null>(() => {
    const s = state();
    if (s.session.state.generating) return null;
    if (s.transcript.state.activeTurnSnapshot !== null) return null;
    if (collectSubagentRoster(s.transcript.state.committedTurns, null, '').length > 0) return null;
    const us = units();
    for (let i = us.length - 1; i >= 0; i--) {
      const u = us.at(i);
      if (!u || u.leaving || u.kind === 'day-separator' || u.kind === 'background-tasks') continue;
      if (u.kind !== 'message') return null;
      const m = u.data as ChatMessage;
      return m.role === 'assistant' && !m.hookNotice ? u.itemId : null;
    }
    return null;
  });

  const userTopGap = UNIT_REGISTRY.message.margin?.top ?? 8;

  // ── Write-phase-owned geometry output signals ─────────────────────────────
  // The ONLY write target for the visible-row set. Written exclusively by
  // commit() in the write phase, with a sameRange equality guard so JSX
  // reconciles only on actual changes.
  const [visible, setVisible] = createSignal<number[]>([], { equals: sameRange });
  const [visibleWrites, setVisibleWrites] = createSignal(0);
  /** Writes the visible set; the rows follow in the same flush (rows mounting here measure synchronously). */
  const writeVisible = (next: number[]) => batch(() => { setVisible(next); setVisibleWrites((n) => n + 1); });

  // appliedTop: the last placement written for each row element, so commit()
  // skips the DOM write when it hasn't changed.
  const appliedTop = new WeakMap<HTMLElement, string>();

  /** Places a row at `top`, by transform. */
  const placeRow = (el: HTMLElement, top: number) => {
    const key = `t${top}`;
    if (appliedTop.get(el) === key) return;
    appliedTop.set(el, key);
    el.style.transform = `translateY(${top}px)`;
  };

  /**
   * @@@rows-follow-units - one row component per visible UNIT, not per visible index. Per index, a unit coming or going
   * above a row (a turn's steps folding or unfolding, a reply committing, an older page loading) handed every row below
   * it a different unit to draw: their text was drawn again, copy buttons blinked and a selection in them was lost.
   * Keyed by unit id, a row keeps its element and only moves. The set is the units at the visible indices; when the
   * units change between two writes of `visible` (its indices are stale until the next commit), the rows already on
   * screen whose unit is still there stay as well: read off stale indices alone, a row whose unit just moved down
   * would unmount and mount again a frame later. A unit that is gone leaves at once, a new unit at a visible index
   * mounts at once. Rows are placed by transform, so a row that stays is never moved in the DOM either (see
   * placeRowsInOrder): moving a node drops the selection inside it.
   */
  /** Unit id → index in the committed tier, rebuilt with it. */
  const committedUnitIndex = createMemo(() => new Map(committedUnits().map((unit, i) => [unit.id, i])));
  /** Where a unit is now; -1 once it is gone. The active tier is short (see firstUnitIndexOf). */
  function unitIndexById(id: string): number {
    const committed = committedUnitIndex().get(id);
    if (committed !== undefined) return committed;
    const active = activeUnits();
    for (let i = 0; i < active.length; i++) if (active[i].id === id) return committedUnits().length + i;
    return -1;
  }
  let rowIdsWrite = -1;
  const interactedRows = new Set<string>();
  let retentionOwner: ChatState | undefined;
  const retainPageRow = (event: Event) => {
    const row = (event.target as Element).closest<HTMLElement>('[data-chat-rows] > [data-index]');
    if (row?.closest('[data-chat-root]') !== outerEl) return;
    const unit = units().at(Number(row?.dataset.index));
    if (unit) interactedRows.add(unit.id);
  };
  const visibleRowIds = createMemo<string[]>((previous) => {
    const write = visibleWrites();
    const us = units();
    const at = new Map<string, number>();
    const owner = state();
    const shown = viewShown();
    if (retentionOwner !== owner || !shown) interactedRows.clear();
    retentionOwner = owner;
    for (const id of interactedRows) {
      const i = unitIndexById(id);
      if (i >= 0) at.set(id, i);
      else interactedRows.delete(id);
    }
    for (const i of visible()) {
      const id = us.at(i)?.id;
      if (id !== undefined) at.set(id, i);
    }
    if (write === rowIdsWrite) {
      for (const id of previous) {
        if (at.has(id)) continue;
        const i = unitIndexById(id);
        if (i >= 0) at.set(id, i);
      }
    }
    rowIdsWrite = write;
    return [...at].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  }, [], { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) });

  /**
   * Places the rows on screen where the virtualizer has their units. A row mounts as soon as its unit appears, before
   * the virtualizer is sized for it (a committed rebuild empties it first), so placement waits for whoever sizes it:
   * the count sync for new units, commit() for a new visible range.
   */
  const placeRows = () => {
    const pt = padTop();
    for (const id of untrack(visibleRowIds)) {
      const el = rowEls.get(id);
      const idx = untrack(() => unitIndexById(id));
      if (el && idx >= 0) placeRow(el, virt.top(idx) + pt);
    }
  };

  // lastVisibleStart/End: mirrors of the last derived visible range, used by
  // the idle prefetch slice (which runs outside the reactive scheduler).
  let lastVisibleStart = 0;
  let lastVisibleEnd = -1;

  const bodySizeOf = (messageId: string) => state().session.state.bodySize(messageId);
  const quotedMessageOf = (messageId: string) => state().session.state.quotedMessage(messageId);
  const estimateContext = (): MeasureCtx => ({
        theme: theme(),
        translate: props.context.translate,
        commands: commands(),
        selfIdentity: props.context.selfIdentity(),
        chatName: props.context.chatName,
        appName: props.context.appName,
        width: containerWidth(),
        isCollapsed: () => false,
        expanded: () => false,
        caches: caches(),
        measureEpoch: measureEpoch(),
        expandedId: expandedUserId(),
        bodySize: bodySizeOf,
        quotedMessage: quotedMessageOf,
        editingMessage: editingMessage(),
        finalReplyId: finalReplyId(),
        latestConversationMessageId: latestConversationMessageId(),
        background: backgroundAttachment(),
  });

  /** What a row is measured with: the estimate's inputs plus what the reader has folded and unfolded. */
  const measureContext = (insetX = 0): MeasureCtx => ({
    ...estimateContext(),
    width: Math.max(0, containerWidth() - 2 * insetX),
    isCollapsed: (id: string) => viewState().isCollapsed(id),
    expanded: (id: string) => viewState().isCollapsed(id),
  });

  // ── Count sync effect ─────────────────────────────────────────────────────
  // The ids the active-tier slots were last sized for, and where that tier started (@@@sizes-follow-units).
  let sizedCommittedLength = 0;
  let sizedActiveIds: (string | undefined)[] = [];
  // The row deltas already cover changes at each numeric slot. Compare the two
  // slot boundaries without those deltas to account only for the reader moving.
  const uncompensatedTop = (index: number) => frame.pendingSizeDeltas.reduce(
    (top, [slot, delta]) => slot < index ? top - delta : top, virt.top(index));
  const movingReader = (committed: number) => {
    const m = anchor();
    if (!virt.count || m.kind !== 'anchor') return;
    const index = unitIndexOf(m.itemId, m.edge);
    if (index < committed) return;
    const prior = sizedActiveIds.indexOf(units().at(index)!.id);
    if (prior < 0 || prior + sizedCommittedLength === index) return;
    return { index, top: uncompensatedTop(prior + sizedCommittedLength) };
  };
  createEffect(() => {
    const us = units();
    theme();
    untrack(() => {
      const estimateCtx = estimateContext();
      // lastWidth > 0 iff onCleanup wrote a snapshot on a prior dispose.
      // Skip the Map.get pass entirely on cold mounts (empty heightmap).
      const currentState = state();
      const hasHeightmapSnapshot = currentState.heightmap.lastWidth > 0;
      const seed = (i: number) => {
        const u = us.at(i);
        if (!u) return 60;
        // A mounted row's reported height first (a row measured before a swap re-seed won't report again, #6578),
        // then the persisted heightmap (no scrollbar drift on remount), then the cheap estimate.
        const live = tweenRegistry.heightOf(u.id);
        if (live !== undefined) return live;
        // A row coming in has no height yet; one going has none left.
        const from = u.leaving ? 0 : presented().tiers.entering.get(u.id);
        if (from !== undefined) return from;
        if (u.activityFold && !viewState().isCollapsed(u.activityFold)) return 0;
        if (hasHeightmapSnapshot) {
          const snapped = currentState.heightmap.get(u.id);
          if (snapped !== undefined) return snapped;
        }
        const unitDef = UNIT_REGISTRY[u.kind];
        // Wrapped row labels need the real column even before their first mount.
        const unitCtx = { ...estimateCtx, width: Math.max(0, estimateCtx.width - 2 * (u.chrome?.insetX ?? 0)) };
        const contentH =
          unitDef.estimate?.(u.data, unitCtx, unitDef.vars ?? {}) ??
          genericEstimate(u.data as unknown as ChatItem, unitCtx);
        return unitReservedHeight(u, contentH);
      };
      // @@@sizes-follow-units (#2296) — virt keeps a size per index across setCount. A unit that moved to an
      // index another unit used to hold must not inherit that unit's size: a pending input pushed down by a
      // hidden zero-height A2A child would read 0, be left out of the visible set, and never mount to measure
      // itself. Committed-tier moves already reseed the whole virtualizer (committed-tier computation); only
      // the slots from the shorter committed prefix on can change hands without that, so only those are compared.
      const committedLength = committedUnits().length;
      const reader = movingReader(committedLength);
      for (let i = Math.min(sizedCommittedLength, committedLength); i < Math.min(virt.count, us.length); i++) {
        const before = i >= sizedCommittedLength ? sizedActiveIds[i - sizedCommittedLength] : undefined;
        if (us.at(i)?.id !== before) onHeightChanged(i, virt.setSize(i, seed(i)));
      }
      virt.setCount(us.length, seed);
      if (reader) onHeightChanged(reader.index - 1, uncompensatedTop(reader.index) - reader.top);
      placeRows();
      sizedCommittedLength = committedLength;
      sizedActiveIds = [];
      for (let i = committedLength; i < us.length; i++) sizedActiveIds.push(us.at(i)?.id);
      refreshTotal();
      const moved = rebuiltUnder;
      rebuiltUnder = null;
      const now = moved ? shownBuild().indexById.get(moved.itemId) : undefined;
      // A scroller that is not drawn keeps the offset the browser froze (@@@skipped-scroller); its next drawn frame
      // projects the anchor, which names a surviving row.
      if (moved && now !== undefined && !frame.skipped) shiftScrollBy(virt.top(now) - moved.top);
      // Defer projection to the write phase: projectAnchor will fire once per
      // frame (not once per row) preventing layout thrashing on streaming updates.
      frame.needsProject = true;
    });
  });

  // Width change: do NOT flush caches. The per-block fingerprint
  // (measureEpoch|width|collapsed) already handles width invalidation.
  // richInline cache is width-independent (intrinsic glyph widths).
  // measureEpoch bumps (on font load) invalidate everything globally.

  // ── Last user message unit index ──────────────────────────────────────────
  // Finds the first unit index (in the full units() view) for the last user-
  // role message. Scans activeTurn first for the freshly-sent message during
  // streaming, then falls back to committed. Used by the visibility check.
  //
  // Memoized on committedBuild + activeTurn identity so it does not
  // recompute on every streaming text patch (only on structural turn changes).
  const lastUserUnitIdx = createMemo(() => {
    committedBuild();
    const transcript = state().transcript.state;
    let targetId: string | null = null;

    // 1. Scan activeTurn backward for the latest user message.
    const active = transcript.activeTurnSnapshot;
    if (active) {
      for (let i = active.items.length - 1; i >= 0; i--) {
        const item = active.items[i];
        if (
          item.kind === 'message' &&
          (item as ChatMessage).role === 'user' &&
          !isDeliveredFromAgent(item)
        ) {
          targetId = item.id;
          break;
        }
      }
    }

    // 1b. A pending prompt is the latest user message before its real turn arrives.
    if (targetId === null && !active) {
      targetId = state().session.state.pendingPrompt?.id ?? null;
    }

    // 2. Fall back to the last committed user message.
    if (targetId === null) {
      targetId = findLastUserMessageId(transcript.committedTurns);
    }

    if (targetId === null) return -1;

    // 3. Map itemId to its first unit index via the O(1) committed map +
    //    O(activeTurn) scan — no full units() scan needed.
    return firstUnitIndexOf(targetId);
  });

  // ── Pure geometry compute functions (called from write phase only) ─────────
  //
  // These functions read virt, shadow values, and Solid signals lazily (signals
  // are never subscribed inside a rAF callback — they just return cached values).
  // They must NOT write any signals or DOM nodes.
  // The arithmetic lives in chat-root/chat-root-geometry.ts; these wrappers read the frame's inputs in order.

  /**
   * Computes the list of unit indices that should be rendered, using the
   * direction-aware asymmetric overscan and the current shadow scroll geometry.
   */
  function computeVisible(): number[] {
    const { start, end } = overscanRange(virt, frame.shadowScrollTop, frame.shadowViewHeight, scrollVelocity(), padTop());
    const n = units().length;
    const visEnd = Math.min(end, n - 1);
    lastVisibleStart = start;
    lastVisibleEnd = visEnd;
    return sizedRows(virt, start, visEnd);
  }

  /**
   * The parse cache keeps what was on screen most recently: tell it which rows are on screen when that changes, and
   * that none are when this view shows another conversation or goes.
   */
  let seen: { from: number; to: number; units: unknown; state: ChatState | null } = { from: -1, to: -1, units: null, state: null };
  onCleanup(() => seen.state?.parseCaches.seeRows(new Set()));
  function seeRows(): void {
    const us = units(), current = state(), from = lastVisibleStart, to = Math.min(us.length - 1, lastVisibleEnd);
    if (seen.from === from && seen.to === to && seen.units === us && seen.state === current) return;
    if (seen.state && seen.state !== current) seen.state.parseCaches.seeRows(new Set());
    seen = { from, to, units: us, state: current };
    const ids = new Set<string>();
    for (let i = from; i <= to; i++) {
      const unit = us.at(i);
      if (unit) for (const id of unitItemIds(unit)) ids.add(id);
    }
    current.parseCaches.seeRows(ids);
  }

  /**
   * Returns true if the latest user message's canvas block intersects the
   * current scroll viewport [st, st+vh]. Called from writePhase using the
   * frame's shadow geometry.
   */
  function computeActiveUserVisible(st: number, vh: number, pt: number): boolean {
    const idx = lastUserUnitIdx();
    if (idx < 0) return true; // no user message yet — nothing to chase
    return itemBlockInView(units(), idx, virt, st, vh, pt);
  }

  // ── Scroll intent (ScrollMode) ────────────────────────────────────────────
  //
  // A declarative intent loaded from ChatState on mount/swap and persisted back
  // ── Scroll anchor (event-sourced intent) ─────────────────────────────────
  //
  // `anchor` is the single source of truth for scroll intent. It changes only
  // on named events: user scroll (readPhase), expand/collapse, send, host
  // setScrollMode, scrollToBottom/scrollToItem. It is NEVER re-derived from
  // geometry on idle frames — that feedback loop is what caused scroll jumps.
  //
  // `expectedScrollTop` tracks the last value we wrote so readPhase can tell
  // a real user scroll (st !== expected) from an idle frame or our own write
  // (st === expected). Deterministic; replaces the old microtask-fragile counter.

  // Structural equality for the anchor signal. Avoids JSON.stringify allocations
  // on every setAnchor call (which happens on every user scroll tick).
  const sameScrollMode = (a: ScrollMode, b: ScrollMode): boolean => {
    if (a.kind !== b.kind) return false;
    if (a.kind === 'anchor' && b.kind === 'anchor') {
      return a.itemId === b.itemId && a.edge === b.edge && a.offset === b.offset;
    }
    return true; // both 'tail'
  };

  // Seeded from the current model's persisted intent (may be default 'tail').
  const [anchor, setAnchorSignal] = createSignal<ScrollMode>(untrack(state).scroll.get(), {
    equals: sameScrollMode,
  });

  // Persist intent to ChatState and update the local signal atomically.
  const setAnchor = (m: ScrollMode) => {
    frame.activityCollapse = null;
    setAnchorSignal(m);
    state().scroll.set(m);
  };

  const writeScrollTop = (top: number) => {
    if (!scrollEl) return;
    // Synchronously update canvas height so scrollTop is never clamped: every
    // caller may be running before this frame's commit() has grown the canvas.
    if (canvasEl) canvasEl.style.height = `${contentH()}px`;
    // Clamp arithmetically: the canvas now has contentH(), so maxScrollTop()
    // matches what the browser would compute. Avoiding the read-back (scrollEl.scrollTop
    // after the write) eliminates the forced layout reflow that the read-back caused. Safe because
    // USER_SCROLL_EPSILON filters any sub-pixel divergence in readPhase.
    const clamped = Math.max(0, Math.min(top, maxScrollTop()));
    scrollEl.scrollTop = clamped;
    frame.expectedScrollTop = clamped;
    frame.aboveResidue = 0;
    // Arm the scheduler so the write phase re-derives the visible set for the
    // new scroll position (the scroll event may not fire for programmatic sets).
    scheduler.request();
  };

  // O(1) lookup: first unit index for the given itemId.
  // Committed tier uses committedIndexById (maintained in lock-step with
  // committedUnits()); active tier falls back to a small linear scan
  // (activeTurn is always short — typically ≤ 5 units per streaming turn).
  // Called from projectAnchor every frame when intent is 'anchor', and from
  // lastUserUnitIdx. Declared as a function (not const) so it is hoisted and
  // accessible from memos created earlier in the component body.
  function firstUnitIndexOf(id: string): number {
    const committedIdx = shownBuild().indexById.get(id);
    if (committedIdx !== undefined) return committedIdx;
    const active = untrack(activeUnits);
    const base = committedUnits().length;
    for (let i = 0; i < active.length; i++) {
      if (!active[i].leaving && unitContainsItem(active[i], id)) return base + i;
    }
    return -1;
  }

  function unitIndexOf(id: string, edge: 'top' | 'bottom' = 'top'): number {
    let i = firstUnitIndexOf(id);
    if (i < 0 || edge === 'top') return i;
    // Bottom anchors refer to the whole source item, including every unit.
    const us = units();
    while (us.at(i + 1)?.itemId === id) i++;
    return i;
  }

  // The ONE function that writes scrollTop. writeScrollTop flushes canvas height
  // first so the browser never clamps scrollTop to a stale (outgoing) canvas
  // height — this is the root cause of "open at top after tab switch".
  const projectAnchor = (m: ScrollMode) => {
    if (!scrollEl) return;

    if (m.kind === 'anchor') {
      const i = unitIndexOf(m.itemId, m.edge);
      if (i >= 0) {
        const rowTop = virt.top(i) + padTop();
        const offset = m.offset;
        if (frame.activityCollapse) {
          // The reader's row holds still through the content-height tween, including offscreen children.
          const collapse = frame.activityCollapse, lane = activityLaneRanges().find(lane => lane.id === collapse.id);
          if (!(collapse.model === state() && collapse.itemId === m.itemId && m.edge === 'top' && lane)
            || foldedHeight(lane) < 0.5) frame.activityCollapse = null;
        }
        const target =
          m.edge === 'top' ? rowTop + offset : rowTop + virt.size(i) - viewHeight() + padBottom() + offset;
        const next = Math.max(0, Math.min(target, maxScrollTop()));
        // Sub-pixel no-op guard: if the settle correction is smaller than 1 px
        // (anchor already matches the current position), skip the write so the
        // browser thumb is never perturbed by a near-zero adjustment.
        // Compare against expectedScrollTop (our last written value) rather than
        // reading scrollEl.scrollTop to preserve the no-DOM-read-in-write-phase
        // invariant established by Option B.
        if (Math.abs(next - frame.expectedScrollTop) < 1) return;
        writeScrollTop(next);
        return;
      }
      return; // Reconciliation can temporarily hide a reading anchor; it cannot authorize following.
    }
    // Tail intent alone authorizes following content growth.
    if (props.stickToBottom !== false) {
      writeScrollTop(maxScrollTop());
    }
  };

  // ── Per-frame height coalescing ───────────────────────────────────────────
  // queueTotalFlush, onHeightChanged, applyAboveCompensation and shiftScrollBy live in chat-root/height-coalesce.ts.
  // `scheduler` and `scrollEl` are read when those functions run: the scheduler is created below, the scroll element
  // is set by its ref on mount.
  const { onHeightChanged, applyAboveCompensation, shiftScrollBy } = createHeightCoalescer(frame, {
    get scheduler() { return scheduler; },
    get scrollEl() { return scrollEl; },
    anchor,
    state,
    unitIndexOf,
    writeScrollTop,
  });

  // ── Frame scheduler — created EAGERLY (before onMount) ───────────────────
  //
  // Hoisted to component scope so tween arming (from UnitRow createEffects)
  // never hits a null reference. Phases guard on scrollEl for pre-mount safety.
  let lastAtBottom: boolean | undefined;
  let protectionDisposed = false;
  let lastProtection: { model: ChatState; callback: NonNullable<ChatCommands['onViewportProtection']>; value: ViewportProtection } | undefined;
  onCleanup(() => { protectionDisposed = true; lastProtection = undefined; });
  const emitViewportProtection = (indices: readonly number[]): void => {
    const callback = commands().onViewportProtection;
    if (!callback) { lastProtection = undefined; return; }
    if (!scrollEl || frame.shadowViewHeight <= 0) return;
    const model = state(), renderedUnits = units();
    const value = collectViewportProtection(indices, index => renderedUnits.at(index), anchor());
    if (lastProtection?.model === model && lastProtection.callback === callback
      && sameViewportProtection(lastProtection.value, value)) return;
    const report = lastProtection = { model, callback, value };
    // Let a host trim its resident model after this geometry commit has finished.
    queueMicrotask(() => {
      if (protectionDisposed || lastProtection !== report) return;
      if (frame.skipped || !scrollEl || frame.shadowViewHeight <= 0) { lastProtection = undefined; return; }
      if (state() !== model || units() !== renderedUnits || commands().onViewportProtection !== callback
        || !sameScrollMode(anchor(), value.anchor)) {
        lastProtection = undefined;
        scheduler.request();
        return;
      }
      callback(value);
    });
  };

  // An instant scroll aborts the browser's smooth scroll where it stands; a step it already queued may still land
  // (see the readPhase smooth branch), so `smoothScrolling` stays on without a target until the reader's own input.
  const abortSmoothScroll = () => {
    if (frame.smoothScrolling && scrollEl) { const at = scrollEl.scrollTop; scrollEl.scrollTop = at; frame.expectedScrollTop = scrollEl.scrollTop; }
    frame.smoothScrollTarget = undefined;
    frame.lastUserScrollAt = 0;
  };

  const emitAtBottom = (value: boolean): void => {
    if (value === lastAtBottom) return;
    lastAtBottom = value;
    props.onAtBottomChange?.(value);
  };

  /** A row's height as its definition measures it; none for a folded activity row. */
  const measuredHeightAt = (ui: number): number | undefined => {
    const u = units().at(ui);
    // A folded activity owns zero height (or its in-flight closing tween). Idle
    // prefetch must not reserve the hidden bubble's full measured height again.
    if (!u || u.leaving || (u.activityFold && !viewState().isCollapsed(u.activityFold))) return undefined;
    const unitDef = UNIT_REGISTRY[u.kind];
    return unitReservedHeight(u, unitDef.measure(u.data, measureContext(u.chrome?.insetX ?? 0), unitDef.vars ?? {}));
  };

  const measureUnitAt = (ui: number): void => {
    if (!viewShown()) return;
    const h = measuredHeightAt(ui);
    if (h === undefined) return;
    const delta = virt.setSize(ui, h);
    if (delta !== 0) onHeightChanged(ui, delta);
  };

  // @@@fold-out-of-view — a bubble that stops being the newest folds (#1012), but not under the reader's eyes: sending a
  // line under a long reply you are reading folded it in that frame, and the tail pin then showed its head instead of
  // the lines you were on (owner 11-14 「发出去之后…上漂一段距离,再往下」). So the one bubble that just lost "newest"
  // while on screen, and is long enough to fold, keeps the reader's expansion; the frame it is out of view, the expansion
  // is dropped and the fold lands as a size change there — above the view, where the above-row compensation keeps what is
  // drawn still. Only that one: the next long bubble to take its place folds the held one, so history never piles up
  // unfolded. Computed, not an effect: the hold must be in place before the rows render this change, or they draw one
  // folded frame first.
  let heldOpen: { key: string; bubbleId: string } | null = null;
  // The bubble's own unit: the first unit holding its item can be the lane around it (the sticky own-message lane).
  const bubbleUnitIndex = (bubbleId: string) => {
    const us = units();
    let index = unitIndexOf(bubbleId.replace(/:batch-\d+$/, ''));
    while (index >= 0 && index < us.length && !(us.at(index)!.kind === 'message' && (us.at(index)!.data as ChatMessage).id === bubbleId)) index++;
    return index < us.length ? index : -1;
  };
  const unitInView = (index: number) => {
    if (!scrollEl || frame.skipped || index < 0) return false;
    const top = virt.top(index) + padTop(), st = scrollEl.scrollTop;
    return top < st + viewHeight() && top + virt.size(index) > st;
  };
  const foldHeld = () => {
    if (!heldOpen) return;
    viewState().setCollapsed(heldOpen.key, false);
    pendingBubbleMeasures.add(heldOpen.bubbleId.replace(/:batch-\d+$/, ''));
    heldOpen = null;
  };
  createComputed(on(latestConversationMessageId, (next, previous) => {
    if (!previous || previous === next) return;
    untrack(() => {
      const index = bubbleUnitIndex(previous);
      const item = index >= 0 ? units().at(index)!.data as ChatMessage : undefined;
      const key = item && conversationBubbleKey(item);
      if (key && !viewState().isCollapsed(key) && virt.size(index) > CONVERSATION_PREVIEW_MAX_H && unitInView(index)) {
        foldHeld();
        viewState().setCollapsed(key, true);
        heldOpen = { key, bubbleId: previous };
        return;
      }
      pendingBubbleMeasures.add(previous.replace(/:batch-\d+$/, ''));
    });
  }));
  const foldHeldOutOfView = () => { if (heldOpen && !unitInView(bubbleUnitIndex(heldOpen.bubbleId))) foldHeld(); };

  function recordReaderScroll(top: number, delta: number): void {
    if (!(Math.abs(delta) > USER_SCROLL_EPSILON)) return;
    frame.expectedScrollTop = top;
    // Absorb a late animation step after a model swap (#6578), then re-project the new model's intent.
    if (frame.smoothScrolling) { frame.needsProject = true; return; }
    frame.activityCollapse = null;
    frame.lastUserScrollAt = performance.now();
    const atBottom = delta > 0 && maxScrollTop() - top <= SCROLL_END_EPSILON_PX;
    if (atBottom) {
      if (anchor().kind !== 'tail') setAnchor({ kind: 'tail' });
    } else {
      const padding = padTop();
      const index = virt.findIndex(Math.max(0, top - padding));
      const unit = units().at(index);
      if (unit) setAnchor({ kind: 'anchor', itemId: unit.itemId, edge: 'top', offset: top - (virt.top(index) + padding) });
    }
    emitAtBottom(atBottom);
  }

  function requestOlderPage(top: number): void {
    const rendered = units();
    const rows = `${rendered.length}\u0000${rendered.at(0)?.id ?? ''}`;
    if (rows !== frame.reachStartRows) { frame.reachStartRows = rows; frame.reachStartFired = false; }
    // @@@older-pages-for-a-reader: scroll up or fill a viewport whose first page cannot scroll (#2403).
    const readingUp = anchor().kind !== 'tail' || (rendered.length > 0 && virt.total() <= frame.shadowViewHeight);
    if (readingUp && top <= Math.max(REACH_START_THRESHOLD_PX, OLDER_PAGE_AHEAD_SCREENS * frame.shadowViewHeight)) {
      if (!frame.reachStartFired) {
        frame.reachStartFired = true;
        showOlderPageLoading(props.onReachStart?.());
      }
    } else frame.reachStartFired = false;
  }

  const readPhase = () => {
    const el = scrollEl;
    if (!el) return;
    // @@@skipped-scroller — a retained page behind another view is skipped (content-visibility, lib/retainedSurface.ts in
    // the desktop app), and its scroller keeps the geometry of its last layout while the model grows. The frame neither
    // reads nor writes it then: its frozen scrollTop against the grown model would read as the reader scrolling up, and
    // the tail would turn into an anchor at the spot they left. No reader input reaches a skipped scroller, so the first
    // drawn frame takes the browser's scrollTop as written and projects the intent the reader had.
    const wasSkipped = frame.skipped;
    // WebView < 105 has no checkVisibility (this runs every frame): there, only a scroller without a box counts as skipped.
    frame.skipped = !viewShown() || !(typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0);
    if (frame.skipped) return;
    if (wasSkipped) {
      frame.expectedScrollTop = el.scrollTop;
      frame.needsProject = true;
    }
    // Read before this frame moves the scroller itself (above-compensation): the reader's position is the one announced.
    const announced = frame.announcedScrollTop !== null && Math.abs(el.scrollTop - frame.announcedScrollTop) <= USER_SCROLL_EPSILON;
    frame.announcedScrollTop = null;
    foldHeldOutOfView();
    for (const id of pendingBubbleMeasures) {
      const index = unitIndexOf(id);
      if (index >= 0) measureUnitAt(index);
    }
    pendingBubbleMeasures.clear();
    // Settle size changes that landed between frames against the previous
    // intent before reading intent from virt (a translation: userDelta survives).
    applyAboveCompensation();
    const st = el.scrollTop;
    // Capture shadow values for the write phase. These are stable for the
    // entire frame: computeVisible/computePin consume them without re-reading.
    frame.shadowScrollTop = st;
    frame.shadowViewHeight = viewHeight();
    // @@@clamp-is-not-a-reader — the position we left is past the end: content got shorter, or the end rounds below it, and the
    // browser put scrollTop at the end. Nobody scrolled. A reader's step up from a position that still exists is a step up.
    if (st < frame.expectedScrollTop) {
      const end = el.scrollHeight - el.clientHeight;
      // `end` is scrollHeight rounded to a whole CSS pixel, so a position within half a pixel of it may still exist.
      if (frame.expectedScrollTop > end + 0.5 && st >= end - 1) frame.expectedScrollTop = st;
    }
    const userDelta = st - frame.expectedScrollTop;
    setScrollVelocity(userDelta);

    // Keep the settle window open while the browser animates; its scroll steps carry no reader intent.
    const target = frame.smoothScrollTarget;
    if (frame.smoothScrolling && target !== undefined) {
      frame.lastUserScrollAt = performance.now();
      frame.expectedScrollTop = st;
      if (Math.abs(st - target) < 1) { frame.smoothScrollTarget = undefined; frame.needsProject = true; }
      schedulePrefetch();
      return;
    }

    // @@@unannounced-scroll — the browser announces every scroll, the reader's included, with a scroll event before the
    // frame that reads it, at the position read here. A scroller taken out of the page and put back (the host moving a
    // retained conversation between its boxes when the reader switches) comes back at 0 without one. Like a skipped scroller's, that offset is the
    // browser's: taken as written, with the intent projected again. Read as the reader's, it turned the tail into an
    // anchor on the first row, and the conversation opened at its top from then on.
    if (announced) recordReaderScroll(st, userDelta);
    else if (Math.abs(userDelta) > USER_SCROLL_EPSILON) {
      frame.expectedScrollTop = st;
      frame.needsProject = true;
    }
    requestOlderPage(st);
    schedulePrefetch();
  };

  const animatePhase = (): boolean => {
    const active = tweenRegistry.advance(performance.now());
    // A row that reached no height leaves the list.
    if ([...untrack(presented).tiers.leaving].some(id => drawn(id) === undefined)) setClosed(count => count + 1);
    return active;
  };

  // ── commit() — single-owner geometry committer ────────────────────────────
  //
  // commit() diffs a new LayoutSnapshot against lastLayout and applies only
  // the changed fields to the DOM / signals. This ensures:
  //   - No DOM read inside the write phase (all reads were in readPhase).
  //   - At most one forced reflow per frame (from projectAnchor if needsProject).
  //   - Zero signal writes on stable frames (snapshot diff + equals guards).

  function commit(next: LayoutSnapshot, nextVisible: number[]): void {
    const prev = frame.lastLayout;

    // Canvas height — write only when changed.
    if (!prev || prev.canvasHeight !== next.canvasHeight) {
      if (canvasEl) canvasEl.style.height = `${next.canvasHeight}px`;
    }

    // Visible set — sameRange, so the rows reconcile on changes only.
    writeVisible(nextVisible);

    // Row positions — only write what actually changed.
    placeRows();

    frame.lastLayout = next;
  }

  function publishDirtyHeight(): void {
    if (frame.totalDirty) {
      frame.totalDirty = false;
      setTotalHeight(virt.total());
    }
  }

  function reprojectAnchor(): void {
    frame.needsProject = false;
    projectAnchor(anchor());
    if (scrollEl) frame.shadowScrollTop = scrollEl.scrollTop;
  }

  const writePhase = (): boolean => {
    if (frame.skipped) return false; // @@@skipped-scroller
    publishDirtyHeight();
    applyAboveCompensation();
    // Projection is coalesced: at most one projectAnchor per frame (not per row).
    // This is the fix for the per-row layout-thrash perf regression.
    //
    // Gate on a settle window instead of a per-frame flag: if the user scrolled
    // (or a smooth-scroll animation ran) within the last SCROLL_SETTLE_MS, skip
    // the correction so the browser thumb is never fought mid-gesture. This
    // eliminates the in-direction jump that a per-frame gate allowed (any rAF
    // tick landing between scroll events would open the old gate mid-drag).
    // While unsettled, scheduler.request() keeps the loop alive so the
    // projection fires after the window without any further events.
    // request() does not increment the converge counter, so it cannot trip
    // the MAX_CONVERGE halt in the frame scheduler.
    if (frame.needsProject) {
      const settled = performance.now() - frame.lastUserScrollAt > SCROLL_SETTLE_MS;
      if (settled) {
        reprojectAnchor();
      } else {
        scheduler.request();
      }
    }
    let nextVisible = computeVisible();
    // @@@tail-settles-before-paint — a reader following the tail sees the bottom in the frame the rows mount.
    // Rows mounting below measure themselves (heights kept from a previous visit, or estimates, fall short of what
    // grew since), but the total and the tail projection above used the old sizes. Left to the next frame, this
    // one draws the rows at their real offsets inside the old canvas, the view a few hundred px above the latest
    // reply (reopening a conversation on a phone: one frame 448 px up, then a jump down). So when following the
    // tail, the rows are mounted first without unmounting any (a row unmounted and mounted again in one flush
    // loses its node, #2296), the total and the tail are settled, and only then the set is trimmed.
    // An anchor needs none of this: rows above it are settled by the above-compensation, its own row does not move.
    const followingTail = anchor().kind === 'tail' && performance.now() - frame.lastUserScrollAt > SCROLL_SETTLE_MS;
    // Rows mounting here measure synchronously; settle their deltas before any
    // row position is computed from the new geometry.
    writeVisible(followingTail ? keepMounted(untrack(visible), nextVisible, units().length, virt) : nextVisible);
    applyAboveCompensation();
    if (followingTail) {
      if (frame.totalDirty && frame.needsProject) {
        publishDirtyHeight();
        reprojectAnchor();
        nextVisible = computeVisible();
      }
      writeVisible(nextVisible);
      applyAboveCompensation();
    }
    const pt = padTop();
    const next: LayoutSnapshot = {
      start: nextVisible[0] ?? 0,
      end: nextVisible[nextVisible.length - 1] ?? -1,
      canvasHeight: contentH(),
    };
    commit(next, nextVisible);
    emitViewportProtection(nextVisible);
    seeRows();

    // With nothing below the fold there is no bottom to go to, wherever the reader's anchor sits.
    emitAtBottom((anchor().kind === 'tail' || maxScrollTop() <= SCROLL_END_EPSILON_PX) && maxScrollTop() - frame.shadowScrollTop <= SCROLL_END_EPSILON_PX);
    frame.lastTopUnitIndex = virt.findIndex(Math.max(0, frame.shadowScrollTop - pt));

    // Emit active-user-message visibility change when the state flips.
    if (props.onActiveUserMessageVisibilityChange) {
      const visible = computeActiveUserVisible(frame.shadowScrollTop, frame.shadowViewHeight, pt);
      if (visible !== frame.lastActiveUserVisible) {
        frame.lastActiveUserVisible = visible;
        props.onActiveUserMessageVisibilityChange(visible);
      }
    }

    return false;
  };

  const scheduler = createFrameScheduler({
    read: readPhase,
    animate: animatePhase,
    write: writePhase,
  });
  onCleanup(() => scheduler.dispose());

  // ── Central tween registry — wired to eager scheduler ────────────────────
  const tweenRegistry = createTweenRegistry(virt, onHeightChanged, {
    requestFrame: () => scheduler.request(),
  });

  tweens = tweenRegistry;

  const presence = createRowPresence(virt, tweenRegistry, onHeightChanged, id => untrack(() => unitIndexById(id)));
  onCleanup(() => presence.dispose());
  createEffect(() => {
    const us = units(), ranges = activityLaneRanges(), current = state(), entering = presented().tiers.entering;
    const open = new Map(ranges.map(range => [range.id, viewState().isCollapsed(range.id)]));
    untrack(() => presence.sync(current, us, ranges, id => open.get(id) ?? false, entering, unit => {
      const def = UNIT_REGISTRY[unit.kind];
      const ctx = estimateContext();
      ctx.width = Math.max(0, ctx.width - 2 * (unit.chrome?.insetX ?? 0));
      return unitReservedHeight(unit, def.estimate?.(unit.data, ctx, def.vars ?? {}) ?? 80);
    }));
  });

  // ── Invalidation bridge — the single reactive input list ─────────────────
  //
  // One createEffect reads every layout-affecting signal, marks the projection
  // dirty and calls scheduler.request(). This replaces the per-memo dependency
  // curation that drifted (and caused blank transcripts / stale pins). Any
  // layout input change => one arm, never more, never fewer.
  //
  // @@@project-on-every-layout-input — arming the scheduler alone re-derives the
  // visible set and the canvas height but leaves scrollTop where it was, so an
  // input that moves the END of the canvas silently un-pins a `tail` intent by
  // exactly its own size. padBottom (the composer slot) and viewHeight both
  // arrive from ResizeObservers, i.e. after the frame that projected the tail:
  // the composer is portalled in once history loads, the pane settles its own
  // size around the same time. Neither touches `virt`, so neither is covered by
  // the count-sync / onHeightChanged projections — measured shortfall was one
  // composer height (120px) and one viewport shrink (80px) respectively.
  // The scroll position is a layout output like the others; every input to
  // contentH()/maxScrollTop() re-projects the current intent.
  //
  // Output signals (visible, pin) are intentionally NOT in this list —
  // reading them here would create a feedback loop.
  createEffect(() => {
    // units() already tracks committedBuild() transitively — no need to
    // list it here separately.
    units();
    totalHeight();
    padTop();
    padBottom();
    viewHeight();
    containerWidth();
    measureEpoch();
    expandedUserId();
    editingMessage();
    finalReplyId();
    latestConversationMessageId();
    backgroundAttachment();
    frame.needsProject = true;
    scheduler.request();
  });

  // Idle-time prefetch state — referenced by readPhase / schedulePrefetch
  let prefetchIdleId: ReturnType<typeof requestIdleCallback> | null = null;
  let prefetchStart = -1;
  let prefetchEnd = -1;

  const schedulePrefetch = () => {
    if (!viewShown() || prefetchIdleId !== null) return;
    // Ahead-of-viewport measurement is optional; missing WebKit APIs must not abort the frame before rows commit.
    if (typeof requestIdleCallback !== 'function' || typeof cancelIdleCallback !== 'function') return;
    prefetchIdleId = requestIdleCallback(runPrefetchSlice, { timeout: 500 });
  };

  const cancelPrefetch = () => {
    if (prefetchIdleId !== null) {
      cancelIdleCallback(prefetchIdleId);
      prefetchIdleId = null;
    }
  };

  const runPrefetchSlice = (deadline: IdleDeadline) => {
    prefetchIdleId = null;
    if (!viewShown()) return;

    const visStart = lastVisibleStart;
    const visEnd = lastVisibleEnd;
    const us = units();
    const n = us.length;
    if (n === 0) return;

    const ahead = Math.min(visEnd + PREFETCH_AHEAD, n - 1);
    const behind = Math.max(visStart - PREFETCH_BEHIND, 0);

    if (prefetchStart < 0 || prefetchEnd < 0) {
      prefetchStart = visEnd + 1;
      prefetchEnd = ahead;
    }

    let measured = 0;


    while (prefetchStart <= prefetchEnd && deadline.timeRemaining() >= PREFETCH_MIN_REMAINING_MS) {
      measureUnitAt(prefetchStart);
      measured++;
      prefetchStart++;
    }

    if (prefetchStart > prefetchEnd) {
      let backCursor = visStart - 1;
      while (backCursor >= behind && deadline.timeRemaining() >= PREFETCH_MIN_REMAINING_MS) {
        measureUnitAt(backCursor);
        measured++;
        backCursor--;
      }
    }

    if (measured > 0 && prefetchStart <= prefetchEnd) {
      schedulePrefetch();
    }
  };

  createEffect(() => {
    if (viewShown()) scheduler.request();
    else cancelPrefetch();
  });

  // ── Scroll helpers ────────────────────────────────────────────────────────
  // @@@smooth-return-lands — the one way to start a smooth scroll. It ends at the browser's scrollend (onScrollEnd below),
  // so a distance the browser does not animate is written at once: it fires no scroll and no scrollend. Already there,
  // a zero-length animation also held the settle window open, and the rows of the send that asked for it (the composer
  // returns the reader to the end) waited it out below the view, ~120 ms.
  const smoothScrollTo = (el: HTMLElement, top: number) => {
    if (Math.abs(top - el.scrollTop) <= SCROLL_END_EPSILON_PX) { writeScrollTop(top); return; }
    frame.smoothScrolling = true;
    frame.smoothScrollTarget = top;
    el.scrollTo({ top, behavior: 'smooth' });
  };

  const doScrollToTop = (opts?: { behavior?: ScrollBehavior }) => {
    const el = scrollEl;
    if (!el) return;
    const firstUnit = units().at(0);
    if (firstUnit) {
      setAnchor({ kind: 'anchor', itemId: firstUnit.itemId, edge: 'top', offset: -padTop() });
    }
    if (opts?.behavior === 'smooth') smoothScrollTo(el, 0);
    else writeScrollTop(0);
  };

  const doScrollToBottom = (opts?: { behavior?: ScrollBehavior }) => {
    const el = scrollEl;
    if (!el) return;
    const target = maxScrollTop();
    setAnchor({ kind: 'tail' });
    if (opts?.behavior === 'smooth') smoothScrollTo(el, target);
    else writeScrollTop(target);
  };

  const committedViewerInput = createMemo(() => latestViewerInput(projectedCommitted(), props.context.selfIdentity()?.userId));
  createEffect(() => {
    if (!theme().layout.agentConversation) return;
    const inputs = projectedInputs();
    const turn = activeTurnWithInputs(inputs.active, state().session.state.pendingPrompt, inputs.waiting, state().transcript.state.committedTurns);
    const input = turn ? latestViewerInput([turn], props.context.selfIdentity()?.userId, committedViewerInput()) : committedViewerInput();
    untrack(() => {
      if (resetActivityOnInput(state(), input, viewState())) {
        // Received/reconciled inputs may update folds, never the reader's scroll intent.
        // The host's local send action selects its scroll mode before asynchronous work.
        frame.needsProject = true;
        scheduler.request();
      }
    });
  });

  const doScrollToItem = (id: string, opts?: ScrollToItemOptions) => {
    const el = scrollEl;
    if (!el) return;
    const targetState = state(), generation = ++itemScrollGeneration;
    const ownsScroll = () => generation === itemScrollGeneration && state() === targetState;

    const us = units();
    let unitIdx = -1;
    for (let i = 0; i < us.length; i++) {
      if (unitContainsItem(us.at(i), id)) {
        unitIdx = i;
        break;
      }
    }
    if (unitIdx < 0) return;

    let itemTotalH = 0;
    for (let i = unitIdx; i < us.length; i++) {
      if (!unitContainsItem(us.at(i), id)) break;
      itemTotalH += virt.size(i);
    }

    const idx = unitIdx;
    const rowH = itemTotalH;

    const align = opts?.align ?? 'start';
    const extraOffset = opts?.offset ?? 0;
    const behavior = opts?.behavior ?? 'auto';

    const computeTarget = () => itemScrollTarget({ rowTop: virt.top(idx) + padTop(), rowHeight: rowH,
      viewportHeight: Math.max(0, el.clientHeight - padBottom()), align, offset: extraOffset });

    const t0 = computeTarget();
    if (us.at(idx)?.children) requestAnimationFrame(() => {
      if (!ownsScroll()) return;
      const step = Array.from(el.querySelectorAll<HTMLElement>('[data-process-step]')).find(node => node.dataset.itemId === id);
      const viewport = step?.closest<HTMLElement>('[data-slot="conversation-process-steps"]');
      if (step && viewport) {
        viewport.scrollTop += step.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        viewport.dispatchEvent(new Event('scroll'));
      }
    });

    // Keep the requested reading edge anchored. End alignment follows the
    // measured composer height when its draft or attachments resize the slot.
    const anchorUnit = us.at(idx);
    if (anchorUnit) {
      const newOffset = t0 - (virt.top(idx) + padTop());
      setAnchor({
        kind: 'anchor',
        itemId: anchorUnit.itemId,
        edge: align === 'end' ? 'bottom' : 'top',
        offset: align === 'end' ? extraOffset : newOffset,
      });
    }

    if (behavior === 'smooth') {
      smoothScrollTo(el, t0);
    } else {
      writeScrollTop(t0);
      requestAnimationFrame(() => {
        if (!ownsScroll()) return;
        const t1 = computeTarget();
        writeScrollTop(t1);
      });
    }
  };

  // An older page is one more rebuild of the committed tier, like any other prepend or seed: the rebuild reseeds the
  // virtualizer by row identity and moves the scroll offset with the reader's row (@@@rebuild-moves-with-reader).
  const doLoadOlder = (turns: TranscriptTurn[]) => {
    if (turns.length > 0) state().transcript.history.prepend(turns);
  };

  // ── Snapshot / restore helpers ────────────────────────────────────────────
  //
  // snapshotInto: persist only the heightmap. The scroll intent (ScrollMode)
  // is already kept current in ChatState by setAnchor() — no extra DOM reads
  // needed here. Called by the dispose onCleanup and by the swap effect.

  function snapshotInto(target: ChatState, committed = untrack(committedUnits)): void {
    // Committed units only (not live units()): the committed-tier computation
    // passes the OUTGOING build, so the ids match the sizes virt still holds for
    // them — virt is reseeded right after. Active-turn units are ephemeral and
    // intentionally excluded; they are re-estimated on next mount.
    const w = untrack(containerWidth);
    target.heightmap.setAll(committed.map((unit, index) => [unit.id, virt.size(index)]));
    target.heightmap.lastWidth = w;
    // ScrollMode is already persisted continuously by setAnchor() in readPhase
    // and by host calls to setScrollMode(). No DOM-derived anchor write here.
  }

  // attach: load the intent from a (possibly new) model and project it onto
  // the DOM. Synchronously flushes canvas height before writing scrollTop so
  // the browser never clamps to the outgoing model's stale canvas height —
  // the root cause of "open at top after tab switch".
  function attach(target: ChatState): void {
    const m = target.scroll.get();
    // Update the local signal without persisting (it already IS the canonical value).
    setAnchorSignal(m);
    projectAnchor(m);
  }

  // ── DOM setup ─────────────────────────────────────────────────────────────
  onMount(() => {
    const el = scrollEl!;

    // Populate the controls holder so handle delegates resolve immediately.
    if (props.controls) {
      props.controls.scrollToTop = doScrollToTop;
      props.controls.scrollToBottom = doScrollToBottom;
      props.controls.scrollToItem = doScrollToItem;
      props.controls.loadOlder = doLoadOlder;
      props.controls.toggleCollapsed = (id) => viewState().toggleCollapsed(id);
      props.controls.composerSlot = composerSlotEl ?? null;
      props.controls.heroSlot = heroSlotEl ?? null;
      props.controls.contentOverlay = contentOverlaySlotEl ?? null;
      props.controls.setComposerPlacement = setComposerPlacement;
      props.controls.reconcileNow = () => {
        // The host just changed the React composer in this same task. Read its
        // final size and mount/place the Solid rows before either side paints.
        updateSlotPadBottom();
        readPhase();
        writePhase();
      };
      // Declarative scroll intent: host sets intent; ChatRoot projects it.
      // A new intent supersedes a smooth scroll still in flight: left armed, the above-compensation would re-aim it
      // at its old target and slide the view there, until the settle window let the projection jump back.
      props.controls.setScrollMode = (m: ScrollMode) => {
        abortSmoothScroll();
        setAnchor(m);
        projectAnchor(m);
      };
      // Notify the view creator that all controls are wired.
      props.controls.onMounted?.();
    }

    const onScroll = () => { frame.announcedScrollTop = el.scrollTop; scheduler.request(); };
    // @@@smooth-return-lands — the browser ends its animation with scrollend, also where it stopped short of the target:
    // the end it can reach is rounded to device pixels, and at a fractional scale (Windows at 125 % or 150 %) it sits up
    // to a pixel and a half above an end computed from row heights. Waiting there for scrollTop to come within a pixel
    // of the target kept the return running, and its settle window held every projection back, the tail's included,
    // until the reader's next input: a message just sent stayed under the composer.
    const onScrollEnd = () => {
      if (!frame.smoothScrolling || frame.smoothScrollTarget === undefined) return;
      frame.smoothScrollTarget = undefined;
      frame.needsProject = true;
      scheduler.request();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('scrollend', onScrollEnd);
    onCleanup(() => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('scrollend', onScrollEnd);
      cancelPrefetch();
    });

    // Reader input can interrupt a smooth return; without it, a late animation step remains browser movement,
    // including after landing or a model swap, and must not replace the current reading intent.
    const doc = el.ownerDocument;
    const onReaderInput = () => {
      if (frame.smoothScrolling) { abortSmoothScroll(); frame.smoothScrolling = false; }
    };
    const readerInputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of readerInputs) doc.addEventListener(type, onReaderInput, { capture: true, passive: true });
    onCleanup(() => {
      for (const type of readerInputs) doc.removeEventListener(type, onReaderInput, { capture: true });
    });

    // On dispose: snapshot measured row heights and scroll anchor into ChatState
    // so the next mount can seed the Virtualizer and restore position without
    // scrollbar drift (e.g. when switching conversation tabs).
    onCleanup(() => snapshotInto(state()));

    // @@@tail-settles-before-paint, resize side — ResizeObserver deliveries land after this frame's write phase
    // and before its paint. The effect @@@project-on-every-layout-input re-projects on the next frame, so the frame
    // in between is drawn short of the bottom by the change (the phone composer arriving under a conversation that
    // is reopened: one frame 90 px short, then a jump). A reader following the tail is settled here, in this frame.
    const settleTailNow = () => {
      if (frame.skipped || anchor().kind !== 'tail' || props.stickToBottom === false) return;
      if (frame.smoothScrolling || performance.now() - frame.lastUserScrollAt <= SCROLL_SETTLE_MS) return;
      writeScrollTop(maxScrollTop());
    };
    // @@@view-height-at-mount (#6578) — read now: the RO's first delivery lands after rAF, i.e. after attach() below projected against the 600 seed.
    const syncViewHeight = () => { if (el.clientHeight > 0) setViewHeight(el.clientHeight); };
    const roHeight = new ResizeObserver(() => { syncViewHeight(); settleTailNow(); });
    roHeight.observe(el);
    onCleanup(() => roHeight.disconnect());
    syncViewHeight();

    // Target the zero-height probe instead of canvasEl so this observer only fires
    // on genuine column width changes and not on canvas height mutations from
    // streaming/tween updates.
    if (widthProbeEl) {
      const roWidth = new ResizeObserver((entries) =>
        updateContentColumnGeometry(entries.find((entry) => entry.target === widthProbeEl)?.borderBoxSize[0]?.inlineSize));
      roWidth.observe(widthProbeEl);
      roWidth.observe(el);
      updateContentColumnGeometry();
      onCleanup(() => roWidth.disconnect());
    }

    // Composer slot: measure its height and drive padBottom. Delegates to
    // updateSlotPadBottom so the slot has ONE measurement definition: the
    // observer used contentRect (content box) while setComposerPlacement used
    // getBoundingClientRect (border box), and the slot carries an 8px bottom
    // padding under the same backdrop — so the two paths reserved different
    // amounts for the same strip and the transcript stepped 8px on every
    // placement change.
    if (props.composer === 'slot' && composerSlotEl) {
      const roSlot = new ResizeObserver(entries => { updateSlotPadBottom(entries.at(0)?.borderBoxSize.at(0)?.blockSize); settleTailNow(); });
      roSlot.observe(composerSlotEl);
      onCleanup(() => roSlot.disconnect());
    }

    const handleUserCardClick = (target: HTMLElement): boolean => {
      // The explicit expand action and the body of a collapsed bubble both expand the message.
      const expand = target.closest<HTMLElement>('[data-expand-user-card]');
      if (expand?.dataset.expandUserCard) {
        if (expand.dataset.conversationBubbleKey) viewState().setCollapsed(expand.dataset.conversationBubbleKey, true);
        else setExpandedUserId(expand.dataset.expandUserCard);
        return true;
      }
      const card = target.closest<HTMLElement>('[data-user-card]');
      if (!card?.dataset.userCard) return false;
      if (card.dataset.conversationBubbleKey) {
        if (card.dataset.userCardExpandable === 'true') viewState().setCollapsed(card.dataset.conversationBubbleKey, true);
      } else if (expandedUserId() !== card.dataset.userCard) setExpandedUserId(card.dataset.userCard);
      return true;
    };

    /** Measured height of the rows from `index` on: at the tail, the rows on screen from the clicked one down. */
    const heightFrom = (index: number) => {
      let height = 0;
      for (let i = index; i >= 0 && i < units().length; i++) height += measuredHeightAt(i) ?? 0;
      return height;
    };

    const pinDisclosureRow = (itemId: string, index: number) => {
      if (index < 0 || !scrollEl) return;
      const offset = scrollEl.scrollTop - (virt.top(index) + padTop());
      setAnchor({ kind: 'anchor', itemId, edge: 'top', offset });
    };

    /**
     * Following shows the new bottom. It keeps following while the clicked header stays in that view; when opening would
     * put the header above its top, the row is pinned and read from its head. Closing only shrinks, so it keeps following.
     */
    const toggleFollowing = (target: HTMLElement, id: string) => {
      // The virtual row holding the toggle: a step, narration or delivery names an item inside a row, not a row itself.
      const row = target.closest<HTMLElement>('[data-item-id]:not([data-process-step])')?.dataset.itemId;
      const index = row ? unitIndexOf(row) : -1;
      const before = heightFrom(index), bottomTop = contentH() - viewHeight(), rowTop = virt.top(index) + padTop();
      const scrollTop = scrollEl?.scrollTop ?? 0;
      const header = scrollEl ? scrollTop + target.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top : rowTop;
      // A disclosure that adds rows re-follows within the toggle, so the pin takes the header's place from before it.
      viewState().toggleCollapsed(id);
      const grown = heightFrom(index) - before;
      if (!row || index < 0 || grown <= 0 || header >= bottomTop + grown) return;
      // The header stays whole: one already cut by the top edge is pinned at that edge.
      setAnchor({ kind: 'anchor', itemId: row, edge: 'top', offset: Math.min(scrollTop - rowTop, header - rowTop) });
    };

    /**
     * While a reply runs, its next remark splits the step group before it, and the later steps get a group of their own.
     * A step the reader opened stays in view: every group that could come to hold one is open, and no other. Taken before
     * the toggle, run after it: a group being opened has its steps only then, one being closed only before.
     */
    const carryOpenStep = (toggle: HTMLElement) => {
      const child = toggle.closest<HTMLElement>('[data-process-child]') ?? toggle.closest<HTMLElement>('[data-row-kind="tool-run"]');
      const process = child?.closest<HTMLElement>('[data-process-id]');
      if (process?.dataset.live !== 'true') return undefined;
      let head: Element | null = child;
      while (head instanceof HTMLElement && head.dataset.rowKind !== 'tool-run') head = head.previousElementSibling;
      const group = head?.querySelector<HTMLElement>('[data-slot="tool-run"]');
      const turnId = group?.dataset.turnId;
      const current = group?.querySelector<HTMLElement>('[data-collapse-id]')?.dataset.collapseId;
      if (!turnId || !current) return undefined;
      const rows = () => {
        const header = process.querySelector(`[data-collapse-id="${CSS.escape(current)}"]`)?.closest('[data-process-step]');
        const found: HTMLElement[] = [];
        for (let row = header?.nextElementSibling; row instanceof HTMLElement && row.dataset.processChild !== undefined; row = row.nextElementSibling) found.push(row);
        return found;
      };
      const before = rows();
      return () => {
        const open = (row: Element) => {
          const key = row.querySelector<HTMLElement>('[data-collapse-id]')?.dataset.collapseId;
          return !!key && viewState().isCollapsed(key);
        };
        const shown = viewState().isCollapsed(current), steps = shown ? rows() : before;
        const last = shown ? steps.findLastIndex(open) : -1;
        steps.forEach(({ dataset }, index) => {
          const next = toolRunId(turnId, dataset.itemId!);
          if (next !== current) viewState().setCollapsed(next, index <= last);
        });
      };
    };

    const disclose = (collapseTarget: HTMLElement, id: string) => {
      if (anchor().kind === 'tail' && props.stickToBottom !== false) {
        toggleFollowing(collapseTarget, id);
        return;
      }
      // Readers in history keep what they clicked. Pin the row through its height tween. Namespaced toggle IDs can supply a different row anchor.
      const anchorId = collapseTarget.dataset.collapseAnchor ?? id;
      const idx = unitIndexOf(anchorId);
      const activity = activityLaneRanges().find(lane => lane.index === idx);
      if (activity && viewState().isCollapsed(id)) {
        const next = units().at(activity.end);
        if (scrollEl) {
          const height = foldedHeight(activity);
          const following = next ? scrollEl.scrollTop - virt.top(activity.end) - padTop() : null;
          // Keep a visible conclusion in place. When it is off screen, pin the header the reader clicked.
          const headerOffset = scrollEl.scrollTop - virt.top(activity.index) - padTop();
          const [itemId, offset] = following !== null && -following >= userTopGap && -following < viewHeight() - padBottom()
            ? [next!.itemId, following]
            : [units().at(activity.index)?.itemId ?? id, headerOffset];
          abortSmoothScroll();
          setAnchor({ kind: 'anchor', itemId, edge: 'top', offset });
          if (height > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) frame.activityCollapse = { model: state(), id, itemId };
        }
        else setAnchor({ kind: 'anchor', itemId: id, edge: 'top', offset: -userTopGap });
        viewState().toggleCollapsed(id);
        return;
      }
      pinDisclosureRow(anchorId, idx);
      viewState().toggleCollapsed(id);
    };

    const onClick = (e: Event) => {
      const target = e.target as HTMLElement;
      if (handleUserCardClick(target)) return;
      const collapseTarget = target.closest<HTMLElement>('[data-collapse-id]');
      if (collapseTarget?.dataset.collapseId) {
        const id = collapseTarget.dataset.collapseId;
        const carry = carryOpenStep(collapseTarget);
        disclose(collapseTarget, id);
        carry?.();
        return;
      }

      if (expandedUserId() !== null) {
        setExpandedUserId(null);
      }
    };
    const clickTarget = outerEl ?? el;
    // The browser owns summary activation (including Enter and Space). The view owns
    // the open state across virtual row mounts, and remeasures the row when it changes.
    const onToggle = (event: Event) => {
      const box = event.target as HTMLDetailsElement;
      const id = box.dataset.markdownDisclosure;
      if (!id || viewState().isCollapsed(id) === box.open) return;
      disclose(box, id);
      // Revealing the body may itself push an older reply past the preview limit.
      if (box.open) handleUserCardClick(box);
    };
    clickTarget.addEventListener('toggle', onToggle, true);
    clickTarget.addEventListener('click', onClick);
    onCleanup(() => {
      clickTarget.removeEventListener('toggle', onToggle, true);
      clickTarget.removeEventListener('click', onClick);
    });

    // Drawn again after being skipped (@@@skipped-scroller): content-visibility moves no ResizeObserver, so this is
    // the wake for a page whose stream ended while it was away.
    const drawn = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) scheduler.request();
    });
    drawn.observe(el);
    onCleanup(() => drawn.disconnect());

    // Attach to the initial model: load its persisted scroll intent and project
    // it onto the DOM. Flushes canvas height first so scrollTop is never clamped.
    attach(state());

    // ── Model-swap effect (view.setModel path) ────────────────────────────
    // The committed-tier effect snapshots the outgoing model and resets virt; this effect may run
    // before count-sync re-seeds it (#6578), so it only loads the incoming intent and leaves the
    // projection to the next write phase — no paint can happen before that rAF.
    createEffect(
      on(
        state,
        (next) => {
          // Reset visibility cache so the next writePhase re-emits for the new
          // conversation, even if the boolean value happens to be the same.
          frame.lastActiveUserVisible = undefined;
          lastAtBottom = undefined;
          setAnchorSignal(next.scroll.get());
          // A gesture or smooth scroll on the outgoing model must not hold this projection back.
          abortSmoothScroll();
          frame.needsProject = true;
          scheduler.forceReconcile(() => {
            frame.totalDirty = true;
          });
        },
        { defer: true }
      )
    );

    // Force an initial reconcile pass so the scheduler runs once on attach.
    scheduler.forceReconcile(() => {
      frame.totalDirty = true;
    });
  });

  // ── Active-turn id set ────────────────────────────────────────────────────
  const activeTurnItemIds = createMemo(() => {
    const active = state().transcript.state.activeTurnSnapshot;
    const ids = new Set(active?.items.map((i) => i.id) ?? []);
    const pendingPrompt = state().session.state.pendingPrompt;
    if (pendingPrompt) ids.add(pendingPrompt.id);
    return ids;
  });

  const currentMessageId = createMemo<string | null>(() => {
    return findLastUserMessageId(state().transcript.state.committedTurns);
  });

  const turnStatus = () => state().transcript.state.turnStatus;

  // ── Render ────────────────────────────────────────────────────────────────
  /** One row: its wrapper stays for as long as its unit id is visible; it draws only while the unit exists. */
  const renderRow = (rowId: string): HTMLDivElement => {
    const unitIndex = createMemo(() => unitIndexById(rowId));
    const u = createMemo(() => { const i = unitIndex(); return i < 0 ? undefined : units().at(i); });
    const isActiveTurn = () => {
      const unit = u();
      return unit ? activeTurnItemIds().has(unit.itemId) : false;
    };

    return (
      <div
        class={unitRowWrapper}
        ref={(el) => {
          rowEls.set(rowId, el);
          onCleanup(() => { if (rowEls.get(rowId) === el) rowEls.delete(rowId); });
        }}
        data-index={String(unitIndex())}
      >
        <Show when={u()}>
          <UnitRow
            unit={u()!}
            index={unitIndex()}
            rowWidth={containerWidth()}
            theme={theme()}
            viewState={viewState()}
            tweenRegistry={tweenRegistry}
            onTweenReleased={presence.release}
            claimEntrance={claimEntrance}
            folds={committedFolds()}
            isActiveTurn={isActiveTurn()}
            caches={caches()}
            measureEpoch={measureEpoch()}
            expandedId={expandedUserId()}
            editingMessage={editingMessage()}
            bodySize={bodySizeOf}
            quotedMessage={quotedMessageOf}
            finalReplyId={finalReplyId()}
            latestConversationMessageId={latestConversationMessageId()}
            utteranceHovered={u()?.kind === 'turn-completion' && !!u()?.conversationUtterance
              && hoveredUtterance() === u()?.conversationUtterance}
            background={backgroundAttachment()}
          />
        </Show>
      </div>
    ) as HTMLDivElement;
  };

  return (
    <ChatTranslationProvider value={props.context}>
      <SelfIdentityProvider value={props.context.selfIdentity}>
      <SenderAvatarProvider value={props.context.senderAvatar}>
      <AppNameProvider value={props.context.appName}>
      <ChatNameProvider value={props.context.chatName}>
      <DebugContext.Provider value={debugValue}>
        <ThemeContext.Provider value={theme}>
        <CachesContext.Provider value={caches()}>
          <CommandsContext.Provider value={commands}>
            <TurnStateContext.Provider value={{ currentMessageId, turnStatus }}>
              <div
                ref={(el) => {
                  outerEl = el;
                  el.addEventListener(HTML_RENDER_RETAIN_ROW, retainPageRow);
                  onCleanup(() => el.removeEventListener(HTML_RENDER_RETAIN_ROW, retainPageRow));
                }}
                data-chat-root
                data-chat-layout={theme().layout.preset}
                data-agent-conversation={theme().layout.agentConversation ? 'true' : undefined}
                onMouseOver={event => setHoveredUtterance(utteranceAt(event.target))}
                onMouseOut={event => setHoveredUtterance(utteranceAt(event.relatedTarget))}
                class={outerClip}
                style={scrollElStyle}
              >
                <div
                  ref={(el) => {
                    scrollEl = el;
                  }}
                  data-chat-scroll
                  class={`${scrollContainer}${props.embedded ? ` ${scrollContainerEmbedded}` : ''}${props.class ? ` ${props.class}` : ''}`}
                >
                  {/* Zero-height probe: same max-width cap as rows; the width
                      ResizeObserver targets this to isolate layout-width changes
                      from canvas height mutations (streaming / tween updates). */}
                  <div
                    ref={(el) => {
                      widthProbeEl = el;
                    }}
                    data-chat-width-probe
                    aria-hidden="true"
                    class={`${widthProbeClass} ${contentClass()}`}
                  />
                  <div
                    ref={(el) => {
                      canvasEl = el;
                      el.style.height = `${contentH()}px`;
                    }}
                    data-chat-canvas
                    class={`${canvas} ${contentClass()}`}
                  >
                    <Show when={olderPageLoadingFor() === state()}>
                      <div
                        data-older-page-loading
                        role="status"
                        aria-label={props.context.translate('transcript.loadingOlder')}
                        class={olderPageLoading}
                        style={{ top: `${Math.max(0, padTop() - 18)}px` }}
                      >
                        <span class={olderPageLoadingDot} /><span class={olderPageLoadingDot} /><span class={olderPageLoadingDot} />
                      </div>
                    </Show>
                    <OrderedRows ids={visibleRowIds} render={renderRow} />
                  </div>
                </div>
                {/* Content overlay slot: absolute cover above transcript/scroll,
                    below the composer (z-index 15). Hosts portal loading/empty/
                    disabled states into this element. */}
                <Show when={props.contentOverlay}>
                  <div
                    ref={(el) => {
                      contentOverlaySlotEl = el;
                    }}
                    class={contentOverlaySlotClass}
                  />
                </Show>
                {/* Composer slot: full-width positioning layer; the inner
                    centered div is what the host portals its React composer
                    into, and what the ResizeObserver measures for padBottom. */}
                <Show when={props.composer === 'slot'}>
                  <div
                    ref={(el) => {
                      composerSlotLayerEl = el;
                    }}
                    data-chat-composer-placement={effectiveComposerPlacement()}
                    class={`${effectiveComposerPlacement() === 'bottom' ? composerSlotClass : composerSlotCenteredClass}${composerAnimating() ? ` ${composerSlotAnimatingClass}` : ''}`}
                  >
                    <div
                      ref={(el) => {
                        heroSlotEl = el;
                      }}
                      class={`${heroSlotClass} ${effectiveComposerPlacement() === 'bottom' ? heroSlotHiddenClass : heroSlotVisibleClass} ${effectiveComposerPlacement() === 'bottom-with-hero' ? heroAboveComposerClass : ''}`}
                    />
                    <div
                      ref={(el) => {
                        composerSlotEl = el;
                      }}
                      class={`${composerSlotInnerClass}${effectiveComposerPlacement() === 'center' ? ` ${composerSlotInnerCenteredClass}` : ''}`}
                    />
                  </div>
                </Show>
              </div>
            </TurnStateContext.Provider>
          </CommandsContext.Provider>
        </CachesContext.Provider>
        </ThemeContext.Provider>
      </DebugContext.Provider>
      </ChatNameProvider>
      </AppNameProvider>
      </SenderAvatarProvider>
      </SelfIdentityProvider>
    </ChatTranslationProvider>
  );
}
