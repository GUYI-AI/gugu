import { createEffect, on, onCleanup } from 'solid-js';
import type { ChatRootProps, EngineControls } from '../ChatRoot';
import type { createFrameScheduler } from '../components/engine/frame-scheduler';
import type { ChatState, ScrollMode } from '../state/chat-state';
import type { FrameState } from './frame-state';
import { SCROLL_SETTLE_MS } from './viewport-frame';

type ViewportElements = {
  scroller: () => HTMLDivElement | undefined;
  outer: () => HTMLDivElement | undefined;
  widthProbe: () => HTMLDivElement | undefined;
  composerSlot: () => HTMLElement | undefined;
  heroSlot: () => HTMLElement | undefined;
  contentOverlay: () => HTMLElement | undefined;
};

type ViewportMount = {
  props: Pick<ChatRootProps, 'composer' | 'controls' | 'stickToBottom'>;
  elements: ViewportElements;
  state: () => ChatState;
  viewState: () => ChatState['viewState'];
  frame: FrameState;
  scheduler: ReturnType<typeof createFrameScheduler>;
  abortSmoothScroll: () => void;
  setAnchor: (mode: ScrollMode) => void;
  setAnchorSignal: (mode: ScrollMode) => void;
  projectAnchor: (mode: ScrollMode) => void;
  anchor: () => ScrollMode;
  setViewHeight: (height: number) => void;
  writeScrollTop: (top: number) => void;
  maxScrollTop: () => number;
  updateContentColumnGeometry: (boxWidth?: number) => void;
  updateSlotPadBottom: (boxHeight?: number) => void;
  readPhase: () => void;
  writePhase: () => boolean;
  onClick: (event: Event) => void;
  cancelPrefetch: () => void;
  snapshotInto: (model: ChatState) => void;
  attach: (model: ChatState) => void;
  resetAtBottom: () => void;
  doScrollToTop: EngineControls['scrollToTop'];
  doScrollToBottom: EngineControls['scrollToBottom'];
  doScrollToItem: EngineControls['scrollToItem'];
  doLoadOlder: EngineControls['loadOlder'];
  setComposerPlacement: NonNullable<EngineControls['setComposerPlacement']>;
};

function publishControls(deps: ViewportMount): void {
  const { props, elements, viewState, abortSmoothScroll, setAnchor, projectAnchor, updateSlotPadBottom,
    readPhase, writePhase, doScrollToTop, doScrollToBottom, doScrollToItem, doLoadOlder, setComposerPlacement } = deps;
  const controls = props.controls;
  if (!controls) return;
  controls.scrollToTop = doScrollToTop;
  controls.scrollToBottom = doScrollToBottom;
  controls.scrollToItem = doScrollToItem;
  controls.loadOlder = doLoadOlder;
  controls.toggleCollapsed = (id) => viewState().toggleCollapsed(id);
  controls.composerSlot = elements.composerSlot() ?? null;
  controls.heroSlot = elements.heroSlot() ?? null;
  controls.contentOverlay = elements.contentOverlay() ?? null;
  controls.setComposerPlacement = setComposerPlacement;
  controls.reconcileNow = () => {
    // The host changed the composer in this task. Read and place the rows before either side paints.
    updateSlotPadBottom();
    readPhase();
    writePhase();
  };
  controls.setScrollMode = (mode) => {
    // A previous smooth scroll must not steer the newly requested intent back to its old target.
    abortSmoothScroll();
    setAnchor(mode);
    projectAnchor(mode);
  };
  controls.onMounted?.();
}

function listenForReaderInput(el: HTMLDivElement, deps: ViewportMount): void {
  const { scheduler, cancelPrefetch, frame, abortSmoothScroll } = deps;
  const onScroll = () => scheduler.request();
  el.addEventListener('scroll', onScroll, { passive: true });
  onCleanup(() => {
    el.removeEventListener('scroll', onScroll);
    cancelPrefetch();
  });

  // An actual reader gesture interrupts any smooth scroll still arriving from the browser.
  const doc = el.ownerDocument;
  const onReaderInput = () => {
    if (frame.smoothScrolling) { abortSmoothScroll(); frame.smoothScrolling = false; }
  };
  const readerInputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  for (const type of readerInputs) doc.addEventListener(type, onReaderInput, { capture: true, passive: true });
  onCleanup(() => {
    for (const type of readerInputs) doc.removeEventListener(type, onReaderInput, { capture: true });
  });
}

function observeViewportGeometry(el: HTMLDivElement, deps: ViewportMount): void {
  const { frame, anchor, props, writeScrollTop, maxScrollTop, setViewHeight, elements,
    updateContentColumnGeometry, updateSlotPadBottom } = deps;
  // @@@tail-settles-before-paint: a ResizeObserver runs after the frame write but before paint. Settle the tail now.
  const settleTailNow = () => {
    if (frame.skipped || anchor().kind !== 'tail' || props.stickToBottom === false) return;
    if (frame.smoothScrolling || performance.now() - frame.lastUserScrollAt <= SCROLL_SETTLE_MS) return;
    writeScrollTop(maxScrollTop());
  };
  // @@@view-height-at-mount (#6578): the first observer delivery is after the initial frame would use the 600 px seed.
  const syncViewHeight = () => { if (el.clientHeight > 0) setViewHeight(el.clientHeight); };
  const roHeight = new ResizeObserver(() => { syncViewHeight(); settleTailNow(); });
  roHeight.observe(el);
  onCleanup(() => roHeight.disconnect());
  syncViewHeight();

  // The zero-height probe isolates column width changes from canvas height mutations.
  const widthProbe = elements.widthProbe();
  if (widthProbe) {
    const roWidth = new ResizeObserver((entries) =>
      updateContentColumnGeometry(entries.find((entry) => entry.target === elements.widthProbe())?.borderBoxSize[0]?.inlineSize));
    roWidth.observe(widthProbe);
    roWidth.observe(el);
    updateContentColumnGeometry();
    onCleanup(() => roWidth.disconnect());
  }

  // The slot's observer and placement changes both use its border box, including its padding.
  if (props.composer === 'slot') {
    const composerSlot = elements.composerSlot();
    if (composerSlot) {
      const roSlot = new ResizeObserver(([entry]) => { updateSlotPadBottom(entry?.borderBoxSize[0]?.blockSize); settleTailNow(); });
      roSlot.observe(composerSlot);
      onCleanup(() => roSlot.disconnect());
    }
  }
}

function listenForViewportWake(el: HTMLDivElement, deps: ViewportMount): void {
  const { scheduler, frame } = deps;
  // The visibility watchdog self-heals missed wakes while a pane was away.
  if (typeof document !== 'undefined') {
    const onVisibilityChange = () => {
      if (!document.hidden) scheduler.forceReconcile(() => { frame.totalDirty = true; });
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    onCleanup(() => document.removeEventListener('visibilitychange', onVisibilityChange));
  }
  // A previously skipped scroller can be drawn again without a ResizeObserver delivery.
  const drawn = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) scheduler.request();
  });
  drawn.observe(el);
  onCleanup(() => drawn.disconnect());
}

function followViewportModel(deps: ViewportMount): void {
  const { state, frame, resetAtBottom, setAnchorSignal, abortSmoothScroll, scheduler } = deps;
  // The committed-tier computation snapshots and reseeds. Only load the incoming intent here, then project in the frame.
  createEffect(on(state, (next) => {
    frame.lastActiveUserVisible = undefined;
    resetAtBottom();
    setAnchorSignal(next.scroll.get());
    abortSmoothScroll();
    frame.needsProject = true;
    scheduler.forceReconcile(() => { frame.totalDirty = true; });
  }, { defer: true }));
}

export function mountViewport(deps: ViewportMount): void {
  const { elements, state, frame, snapshotInto, onClick, attach, scheduler } = deps;
  const el = elements.scroller()!;
  publishControls(deps);
  listenForReaderInput(el, deps);
  onCleanup(() => snapshotInto(state()));
  observeViewportGeometry(el, deps);

  const clickTarget = elements.outer() ?? el;
  clickTarget.addEventListener('click', onClick);
  onCleanup(() => clickTarget.removeEventListener('click', onClick));
  listenForViewportWake(el, deps);

  attach(state());
  followViewportModel(deps);
  scheduler.forceReconcile(() => { frame.totalDirty = true; });
}
