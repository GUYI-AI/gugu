/**
 * ChatRoot's per-frame height coalescing: row height changes are queued and settled once per frame, and the size
 * change above the reader is compensated in scrollTop (@@@above-compensation).
 *
 * Extracted from ChatRoot.tsx. The function bodies are ChatRoot's, unchanged apart from `deps.`: they read and write
 * ChatRoot's `frame` (chat-root/frame-state.ts) and call back into ChatRoot through `deps`.
 */
import type { ChatState, ScrollMode } from '@session-chat/state/chat-state';
import type { FrameState } from './frame-state';

type HeightCoalescerDeps = {
  /** Read when a function runs: ChatRoot creates its frame scheduler after the coalescer. */
  readonly scheduler: { request: () => void };
  /** Read when a function runs: ChatRoot's scroll element, set by its ref on mount. */
  readonly scrollEl: HTMLElement | undefined;
  readonly anchor: () => ScrollMode;
  readonly state: () => ChatState;
  readonly unitIndexOf: (id: string, edge?: 'top' | 'bottom') => number;
  readonly writeScrollTop: (top: number) => void;
};

type HeightCoalescer = {
  onHeightChanged: (index: number, delta: number) => void;
  applyAboveCompensation: () => void;
  shiftScrollBy: (delta: number) => void;
};

export function createHeightCoalescer(frame: FrameState, deps: HeightCoalescerDeps): HeightCoalescer {
  const queueTotalFlush = () => {
    if (frame.totalDirty) return;
    frame.totalDirty = true;
    deps.scheduler.request();
  };

  // ── onHeightChanged — deferred (no per-row DOM read) ─────────────────────
  // Sets needsProject instead of calling projectAnchor synchronously so that
  // N row-height changes during a scroll sweep produce at most ONE projectAnchor
  // (and thus at most ONE forced reflow) in the write phase per rAF frame.
  // This collapses the per-row layout-thrash regression from the scroll rework.
  const onHeightChanged = (index: number, delta: number) => {
    if (delta === 0) return;
    frame.pendingSizeDeltas.push([index, delta]);
    queueTotalFlush();
    frame.needsProject = true;
    deps.scheduler.request();
  };

  // @@@above-compensation (#6401) — 视口之上的尺寸变化只做等量 scrollTop 补偿,与原生 scroll anchoring 同语义。
  // 它不是意图重判定 / 重投影:不改 anchor,不受 SCROLL_SETTLE_MS 闸(落定窗口只管 tail/锚的重新判定)。
  // 从前窗口内晚到的量高(视口之上、渲染窗口之外)没人补,读者看到内容整块跳一下,约 120ms 后投影才补回
  // (负载下实测 426px)。补偿在 commit 新 canvas 高度的同一帧、绘制之前写 ⇒ 没有一帧画出「已长高未补偿」。
  // 仍只经 writeScrollTop 写(同时更新 expectedScrollTop ⇒ readPhase 不会把它误读成用户滚动)。
  // 参照行:行锚那一行;其余(tail)取上一帧画在视口上沿的那一行 —— 贴底读者补偿后仍在底部,读者刚往上滚、这一帧还没读到时也不跳。
  // 窗口过后 projectAnchor 的目标恰随补偿平移,被 <1px no-op 守卫跳过 —— 与 #3992 的逐输入重投影交换。
  // 尺寸变化在三处进来,各自在「坐标被读或被画」之前结清:两帧之间(预取、展开)→ readPhase 在判定用户滚动、
  // 从当前 virt 重取锚之前;animate 相的 tween → writePhase 开头、投影之前;setVisible 新挂载的行同步量高 →
  // 挂载之后、写任何 transform / pin 之前。漏掉任一处,那一帧就画出位移,或把位移后的布局记成用户的锚。
  // 浏览器把 scrollTop 存在自己的像素栅格上(实测 DPR 1 时 10946.231 → 10946),补偿量却是小数(tween 高度)。
  // 所以写完要读回浏览器真存下的值:expectedScrollTop 以它为准(否则被舍掉的那点残差会在下一次拖动时被算成
  // 用户位移、被锚吸收,逐帧累加 —— CI 实撞 6 帧累计 2px),残差带进下一次补偿(读者那一行误差 < 1 个像素栅格、不累加)。
  const applyAboveCompensation = () => {
    if (frame.pendingSizeDeltas.length === 0) return;
    const deltas = frame.pendingSizeDeltas;
    frame.pendingSizeDeltas = [];
    if (!deps.scrollEl) return;
    const m = deps.anchor();
    // The collapse projects both shrinking geometry and the viewport together. An additional
    // above-row compensation here would first pull it to the conclusion in the same frame.
    if (frame.activityCollapse?.model === deps.state() && m.kind === 'anchor' && frame.activityCollapse.itemId === m.itemId) return;
    const ref = m.kind === 'anchor' ? deps.unitIndexOf(m.itemId, m.edge) : frame.lastTopUnitIndex;
    if (ref < 0) return;
    let aboveDelta = 0;
    for (const [i, d] of deltas) if (i < ref) aboveDelta += d;
    shiftScrollBy(aboveDelta);
  };

  function shiftScrollBy(delta: number): void {
    if (delta === 0 || !deps.scrollEl) return;
    // 平移,不是改写:用户还没被 readPhase 读到的那段移动(live − expected)原样保留,仍会被判成用户滚动。
    const live = deps.scrollEl.scrollTop;
    const unread = live - frame.expectedScrollTop;
    const carried = frame.aboveResidue;
    deps.writeScrollTop(live + delta + carried);
    const stored = deps.scrollEl.scrollTop;
    frame.aboveResidue = frame.expectedScrollTop - stored;
    frame.expectedScrollTop = stored - unread;
    // Keep an event already received in the same coordinates as the compensated viewport.
    if (frame.announcedScrollTop !== null) frame.announcedScrollTop += stored - live;
    // 平滑滚动的目标是文档坐标:上方长高,目标随之平移,否则落点差一个 delta(之后再被投影拽一下)。
    if (frame.smoothScrolling && frame.smoothScrollTarget !== undefined) {
      frame.smoothScrollTarget += delta;
      deps.scrollEl.scrollTo({ top: frame.smoothScrollTarget, behavior: 'smooth' });
      frame.aboveResidue = 0;
    }
    frame.shadowScrollTop = stored;
  }

  return { onHeightChanged, applyAboveCompensation, shiftScrollBy };
}
