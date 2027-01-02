/** @jsxImportSource solid-js */
/**
 * UnitRow — unit-level row renderer driven by UNIT_REGISTRY.
 *
 * The virtualizer indexes a flat RenderUnit[] array produced by flatten().
 * Each visible unit renders in one instance of this component; ChatRoot keys
 * the instances by unit id, so an instance never switches units.
 *
 * Rendering:
 *   UnitDef.measure(data, ctx) → number  (content height)
 *   UnitDef.Render({ data, ctx })
 *   GroupChrome from the segmenter supplies insetX for horizontal padding.
 *
 * Height reservation:
 *   unitReservedHeight(unit, contentH) = gapBefore + contentH
 *
 * Inter-row spacing lives entirely in unit.gapBefore (top padding). flatten()
 * resolves each seam gap via margin-collapse (max of adjacent UnitDef margins)
 * and stamps it onto the lower unit's gapBefore. No trailing bottom padding is
 * added — each seam is owned by exactly one side.
 *
 * Coming, going and folding:
 *   The LOGICAL reserved height is the exact value returned by measure() for
 *   the current state. The tween registry tracks this target and
 *   interpolates toward it over ~200ms; the virtualizer is driven from the
 *   animated value so rows below reposition in lockstep.
 *
 *   While collapsing (animated height > logical target), a DISPLAY view of the
 *   collapse state lags the logical state to keep the expanded DOM mounted so
 *   the content is clipped-and-revealed rather than popped in/out. An
 *   `overflow: hidden` clip at the animated content height achieves the reveal.
 *   The clip is removed at rest so steady-state rendering is unchanged.
 *
 * Debug overlay: dashed outline at reserved height; red when actual ≠ reserved.
 *   Mismatch check is suppressed while animating (expected mid-tween).
 */

import '@session-chat/styles/source-message-flash.css';
import { useDebug } from '@session-chat/components/contexts/debug-context';
import { useChatTranslator } from '@session-chat/localization';
import { useSelfIdentity } from '@session-chat/lib/self-identity';
import { useAppName } from '@session-chat/lib/app-name';
import { useChatName } from '@session-chat/lib/chat-name';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useViewShown } from '@session-chat/view-visibility';
import type { ChatCaches } from '@session-chat/core/caches';
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { ChatTheme } from '@session-chat/core/theme';
import type { RenderUnit } from '@session-chat/core/units';
import { unitContainsItem, unitReservedHeight } from '@session-chat/core/units';
import { BACKGROUND_TASKS_TOGGLE } from '@session-chat/state/flatten';
import type { ViewState } from '@session-chat/state/view-state';
import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
} from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { TweenHandle, TweenRegistry } from './tween-registry';
import { UNIT_REGISTRY } from './unit-registry';
import { paragraphAttributes } from '@session-chat/state/rv-marker';
import {
  debugLabel,
  debugMismatch,
  debugMismatchText,
  debugOk,
  debugOverlay,
} from './unit-row.css';

// ── Debug overlay ─────────────────────────────────────────────────────────────

function UnitDebugOverlay(props: {
  reserved: number;
  animating: boolean;
  rowEl: () => HTMLElement | undefined;
}) {
  const [mismatch, setMismatch] = createSignal(false);
  const [actualH, setActualH] = createSignal(0);

  onMount(() => {
    const el = props.rowEl();
    if (!el) return;

    const check = () => {
      const h = el.offsetHeight;
      setActualH(h);
      // Suppress mismatch during animation — actual != reserved is expected.
      setMismatch(!props.animating && Math.abs(h - props.reserved) > 0.5);
    };
    const ro = new ResizeObserver(check);
    ro.observe(el);
    onCleanup(() => ro.disconnect());
    requestAnimationFrame(check);
  });

  return (
    <div
      class={`${debugOverlay} ${mismatch() ? debugMismatch : debugOk}`}
      style={{ height: `${props.reserved}px` }}
    >
      <span class={debugLabel}>
        unit · reserved={props.reserved}
        <Show when={mismatch()}>
          {' '}
          <span class={debugMismatchText}>
            ⚠ actual={actualH()} (+{actualH() - props.reserved})
          </span>
        </Show>
      </span>
    </div>
  );
}

// ── UnitRowProps ──────────────────────────────────────────────────────────────

type UnitRowProps = {
  unit: RenderUnit;
  /** Absolute unit index in the flat units array (used by virt.setSize). */
  index: number;
  rowWidth: number;
  theme: ChatTheme;
  viewState: ViewState;
  /** ChatRoot's tween store, advanced by the frame scheduler: the one tween every row height change uses. */
  tweenRegistry: TweenRegistry;
  /** Every fold switch as it stands; a new object each time one flips. */
  folds?: Readonly<Record<string, boolean>>;
  /** Keep a height tween alive when virtualization removes the row that started it. */
  onTweenReleased?: (unit: RenderUnit, target: number) => boolean;
  /** True when the unit's source item is in activeTurn (currently streaming). */
  isActiveTurn?: boolean;
  /** Per-instance cache bundle from ChatRoot. */
  caches: ChatCaches;
  /**
   * Monotonic counter from ChatRoot bumped after fonts load.
   * Threaded into MeasureCtx so blockMemo fingerprints become stale,
   * forcing a re-measure with correct font metrics.
   */
  measureEpoch?: number;
  /**
   * Id of the single currently-expanded user message card (from ChatRoot).
   * Threaded into MeasureCtx so user card measure re-runs when expand toggles.
   */
  expandedId?: string | null;
  editingMessage?: MeasureCtx['editingMessage'];
  bodySize?: MeasureCtx['bodySize'];
  quotedMessage?: MeasureCtx['quotedMessage'];
  /** 跑完后的最后一条回复(从 ChatRoot 来),只有它量出页脚 —— 见 MeasureCtx.finalReplyId。 */
  finalReplyId?: string | null;
  latestConversationMessageId?: string | null;
  utteranceHovered?: boolean;
  /** 后台任务挂在哪条回复的过程行上 —— 见 MeasureCtx.background。 */
  background?: MeasureCtx['background'];
};

// ── UnitRow ───────────────────────────────────────────────────────────────────

/** Whether this row is on screen from behind a fold, or is drawn from an item its page held back (`onHeldShown`). */
function shownFromFold(unit: RenderUnit, viewState: ViewState): boolean {
  // A row of an exchange is mounted while the exchange is folded, at no height: it counts once the exchange is open.
  if (unit.leaving) return false;
  if (unit.activityFold && unit.kind !== 'agent-activity') return viewState.isCollapsed(unit.activityFold);
  return unit.kind === 'conversation-process-steps' || (unit.data as { held?: true } | null | undefined)?.held === true;
}

export function UnitRow(props: UnitRowProps) {
  const shown = useViewShown();
  const debug = useDebug();
  const commands = useCommands();
  const translate = useChatTranslator();
  const self = useSelfIdentity();
  const chatName = useChatName();
  const appName = useAppName();
  let rowEl: HTMLDivElement | undefined;

  const { def, renderUnit, renderDef, insetX, latestConversationMessageId, finalReplyId } = createRowContent(props, shown);

  // ── LOGICAL ctx — the true committed collapse state ─────────────────────────
  // This is what measure() always reads. The tween target comes from here.

  const measureContext = (isCollapsed: MeasureCtx['isCollapsed'], expandedId = props.expandedId): MeasureCtx => ({
    theme: props.theme,
    translate, commands: commands(), selfIdentity: self(), chatName, appName,
    width: Math.max(0, props.rowWidth - 2 * insetX()),
    isCollapsed, expanded: isCollapsed,
    caches: props.caches,
    measureEpoch: props.measureEpoch,
    expandedId,
    bodySize: props.bodySize,
    quotedMessage: props.quotedMessage,
    editingMessage: props.editingMessage,
    finalReplyId: finalReplyId(),
    latestConversationMessageId: latestConversationMessageId(),
    background: props.background,
  });

  let lastContentH = 0;
  /** The switches this row's own height was last measured by. */
  const switches = new Set<string>();
  const contentH = createMemo(() => {
    // Stop tracking changing row data while hidden; showing reads the latest inputs once.
    if (!shown()) return lastContentH;
    const d = def();
    switches.clear();
    // The background panel reaches its row as data, not through a switch read here.
    if (props.unit.kind === 'background-tasks' || props.background?.ownerId === props.unit.itemId) switches.add(BACKGROUND_TASKS_TOGGLE);
    const read = (id: string) => { switches.add(id); return props.viewState.isCollapsed(id); };
    lastContentH = d.measure(renderUnit()!.data, measureContext(read), d.vars ?? {});
    return lastContentH;
  });

  const activityOpen = () => !props.unit.leaving
    && (!props.unit.activityFold || props.viewState.isCollapsed(props.unit.activityFold));
  const logicalReserved = createMemo(() => activityOpen() ? unitReservedHeight(props.unit, contentH()) : 0);

  const tweenHandle = createRowTween(props, activityOpen, logicalReserved, switches);
  const animatedReserved = () => tweenHandle.height();
  const animating = () => tweenHandle.animating();

  // @@@seam-rides-the-tween - a row's seam can change with its height (a reply's narrows as its process folds). The seam is
  // what the content leaves of the height on its way, held between the old and the new one, ❌ the new one at once: that
  // put the difference under the content and stepped it by as much in one frame.
  const gap = createMemo(() => props.unit.gapBefore);
  const seam = createMemo<{ from: number; to: number }>(last => { logicalReserved(); return { from: last.to, to: gap() }; },
    { from: untrack(gap), to: untrack(gap) });
  const paddingTop = () => {
    const { from, to } = seam(), reserved = animatedReserved();
    if (!animating()) return activityOpen() ? to : Math.min(to, reserved);
    return Math.min(reserved, Math.max(Math.min(from, to), Math.min(Math.max(from, to), reserved - contentH())));
  };

  // ── Deferred clip release ─────────────────────────────────────────────────
  // When the tween finishes, hold overflow:hidden + the settled height for one
  // rAF before releasing to height:auto / overflow:visible. This prevents a
  // one-frame pop where the DOM and displayViewState swap content in the same
  // frame that the compositor lays out the last animation position.
  const [clipReleased, setClipReleased] = createSignal(!untrack(animating));

  createEffect(() => {
    const unit = renderUnit();
    if (!unit || !shownFromFold(unit, props.viewState)) return;
    const read = commands().onHeldShown;
    read?.(unit.itemId);
    if (read) unit.heldSteps?.forEach(id => read(id));
  });

  createEffect(() => {
    if (animating()) {
      // Clip immediately when a tween starts (no lag on entering clipped state).
      setClipReleased(false);
    } else {
      // Tween settled — keep the clip for one more frame, then release.
      const rafId = requestAnimationFrame(() => setClipReleased(true));
      onCleanup(() => cancelAnimationFrame(rafId));
    }
  });

  // Keep expanded content mounted while a closing tween clips it.
  const collapsing = () => animating() && animatedReserved() > logicalReserved();
  const displayViewState = {
    isCollapsed: (id: string) => (collapsing() && id === props.unit.itemId) || props.viewState.isCollapsed(id),
  };
  const readDisplayMeasureCtx = () => measureContext(displayViewState.isCollapsed, collapsing() ? props.unit.itemId : props.expandedId);

  let lastDisplayMeasureCtx = untrack(readDisplayMeasureCtx);
  const displayMeasureCtx = createMemo(() => {
    if (shown()) lastDisplayMeasureCtx = readDisplayMeasureCtx();
    return lastDisplayMeasureCtx;
  });

  // ── Animated clip ─────────────────────────────────────────────────────────
  // While animating, clamp the content container to the animated content height
  // (= animatedReserved - paddingTop) and hide overflow so the reveal is smooth.
  // At rest (animating === false), use `auto` / `visible` so steady-state
  // rendering is exactly as before — no clip, no overflow truncation.

  // clipHeight is threaded into RenderCtx so card-style rows (plan, execute)
  // can track their root height to the animated value and keep the bottom
  // border visible throughout the tween.
  const renderCtx: RenderCtx = {
    viewState: displayViewState,
    measureCtx: displayMeasureCtx,
    clipHeight: () => tweenHandle.clipHeight(paddingTop()),
  };

  return (
    <div
      ref={rowEl}
      style={{ position: 'relative' }}
    >
      <Show when={(activityOpen() || animatedReserved() > 0) && renderDef()}>
        {(d) => {
          return (
            <div
              data-row-kind={props.unit.kind}
              data-item-id={props.unit.itemId}
              classList={{ 'msg-src-flash': commands().flashMessageId === props.unit.itemId }}
              data-row-inset={insetX()}
              data-conversation-utterance={props.unit.conversationUtterance}
              {...paragraphAttributes(props.unit.rvParagraph)}
              data-utterance-hovered={props.utteranceHovered || undefined}
              style={{
                'padding-top': `${paddingTop()}px`,
                'padding-bottom': '0px',
                'padding-left': `${insetX()}px`,
                'padding-right': `${insetX()}px`,
              }}
            >
              {/* Clip wrapper — active while animating or during one-frame hold */}
              <div
                style={{
                  opacity: props.unit.activityFold || props.unit.leaving ? Math.min(1, animatedReserved() / Math.max(1, unitReservedHeight(props.unit, contentH()))) : undefined,
                  height: !clipReleased()
                    ? `${Math.max(0, animatedReserved() - paddingTop())}px`
                    : 'auto',
                  overflow: !clipReleased() ? 'hidden' : 'visible',
                }}
              >
                <Dynamic
                  component={d().Render}
                  data={renderUnit()!.data}
                  ctx={renderCtx}
                  vars={d().vars ?? {}}
                />
              </div>
            </div>
          );
        }}
      </Show>
      <Show when={debug()}>
        <UnitDebugOverlay
          reserved={animatedReserved()}
          animating={animating()}
          rowEl={() => rowEl}
        />
      </Show>
    </div>
  );
}

function createRowContent(props: UnitRowProps, shown: Accessor<boolean>) {
  const def = createMemo(() => UNIT_REGISTRY[props.unit.kind]);
  // Keep mounted leaf renderers on their last inputs while hidden. Their own
  // Markdown/process/tool layout memos must not bypass the row measure guard.
  // A row first created while hidden waits until shown before mounting its leaf.
  let lastRenderUnit: UnitRowProps['unit'] | undefined;
  const renderUnit = createMemo(() => {
    const unit = props.unit;
    // A row folding away closes as it was: what its fold took it in with (a settled duration) is drawn when it reopens.
    const folding = !!unit.activityFold && !props.viewState.isCollapsed(unit.activityFold);
    if (shown() && !(folding && lastRenderUnit)) {
      const prepare = def().prepare;
      lastRenderUnit = prepare ? { ...unit, data: prepare(unit.data, props.caches) } : unit;
    }
    return lastRenderUnit;
  });
  const renderDef = createMemo(() => {
    const unit = renderUnit();
    return unit ? UNIT_REGISTRY[unit.kind] : undefined;
  });

  const chrome = createMemo(() => props.unit.chrome);
  const insetX = createMemo(() => chrome()?.insetX ?? 0);
  // Only the previous/new latest bubble changes its expansion policy. Publishing
  // another input must not remeasure every historical row's names and labels.
  const latestConversationMessageId = createMemo(() => {
    const id = props.latestConversationMessageId;
    const replyId = props.unit.kind === 'turn-completion' ? (props.unit.data as { reply?: { id: string } }).reply?.id : undefined;
    return id && (id === replyId || unitContainsItem(props.unit, id.replace(/:batch-\d+$/, ''))) ? id : null;
  });
  const finalReplyId = createMemo(() => {
    const id = props.finalReplyId;
    return id && unitContainsItem(props.unit, id) ? id : null;
  });

  return { def, renderUnit, renderDef, insetX, latestConversationMessageId, finalReplyId };
}


function createRowTween(
  props: UnitRowProps,
  open: Accessor<boolean>,
  logicalReserved: Accessor<number>,
  switches: ReadonlySet<string>,
): TweenHandle {
  // Only a change of state animates: the row coming or going, or a fold switch of its own flipping, whoever flipped it. Layout
  // settling on mount, width or font re-measures and streaming growth change the height too and must snap.
  const state = () => [open(), props.expandedId === props.unit.itemId, props.folds] as const;
  let last = untrack(state);
  const shouldAnimate = (): boolean => {
    const [wasOpen, wasExpanded, before] = last, [isOpen, isExpanded, after] = last = state();
    return isOpen !== wasOpen || isExpanded !== wasExpanded || [...switches].some(id => before?.[id] !== after?.[id]);
  };

  const reg = props.tweenRegistry;
  const getIndex = () => props.index;

  // ChatRoot keys rows by unit id, so this row's key is fixed for its lifetime.
  // `unit.id` rather than `unit.itemId`: an item may be cut into several units
  // (core/units.ts) and only `id` is unique; the heightmap keys on it too.
  const key = untrack(() => props.unit.id);

  // Ownership token: a row that unmounts mid-tween hands the entry to row-presence (onTweenReleased), and the row that
  // mounts for that unit later claims it back. `unregister` must not delete an entry another claimant holds.
  const owner = {};
  let armedUnit = untrack(() => props.unit);
  let armedTarget = untrack(logicalReserved);
  const handle = reg.set(key, getIndex, armedTarget, false, owner);

  createEffect(() => {
    const target = logicalReserved();
    // A flip that leaves this row's height alone is still seen, so it does not animate a later change.
    void props.folds;
    // Ownership metadata must not resubscribe the tween to every streamed
    // data object. Off-screen rows keep their previous renderer inputs.
    armedUnit = untrack(() => props.unit);
    armedTarget = target;
    reg.set(key, getIndex, target, untrack(shouldAnimate), owner);
  });

  onCleanup(() => {
    if (!reg.animating(key) || !props.onTweenReleased?.(armedUnit, armedTarget)) reg.unregister(key, owner);
  });

  return handle;
}
