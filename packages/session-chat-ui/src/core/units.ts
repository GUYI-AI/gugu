import type { TerminalState } from '@gugu/session-core/acp/client';
import type { DeliveryMessagePresentation } from '../state/delivery-presentation';
import type { AgentActivityEvent, AgentActivityGroup } from '../state/agent-activity';
/**
 * Render-unit primitives — the flat virtualization model.
 *
 * The engine virtualizes over a flat `RenderUnit[]` array produced by
 * `state/flatten.ts`.  Each unit is one independently mounted, measured, and
 * rendered row.  Units that belong to the same source `ChatItem` share a
 * `groupId` and are decorated with `groupRole` / `gapBefore` by the flatten
 * pass so that chrome (bubble background, insets, inter-unit gaps) can be
 * painted per-unit without coordination between rows.
 *
 * ── Component authoring ───────────────────────────────────────────────────────
 *
 * Leaf kinds (single-row items):
 *   `defineUnit<D>({ kind, estimate?, measure, Render })`
 *   measure returns a number (row height only) — no `Measured<L>` tree.
 *
 * Multi-unit items (message blocks):
 *   `defineSegmenter<T>({ kind, chrome?, segment })`
 *   segment() returns RenderUnit[] — one per block, entry, etc.
 *   Composites (diff / plan / thinking / file-op) are single-unit segmenters:
 *   segment() returns exactly [unit(...)]; their Render handles internal layout.
 *
 * ── State split (Lane A vs Lane B) ───────────────────────────────────────────
 *
 * Identical to the `ComponentDef` contract in `core/define.ts`:
 * Lane A (layout-affecting): width, expanded(id).
 * Lane B (presentational): hover, shimmer, copied state, timers.
 * Only Lane A values must appear in `UnitDef.measure` and the fingerprint.
 */

import type { Component } from 'solid-js';
import type { ChatTranslator } from '@session-chat/localization';
import type { AcpPermissionRequest, ChatItem, SessionPlans, SyntheticItem, SessionCondition, TurnProcessItem } from '@session-chat/model';
import type { BackgroundTasks } from '@session-chat/state/chat-state';
import type { ChatCaches } from './caches';
import type { MeasureCtx, RenderCtx } from './define';
import type { Margin } from './spacing';

export type { Margin };

// ── GroupRole ─────────────────────────────────────────────────────────────────

/**
 * Position of a unit within its group (all units from one ChatItem).
 *
 * Used by UnitRow to resolve per-unit chrome:
 *   solo   — only unit in the group (most items).
 *   first  — first unit in a multi-unit group (top corners / top padding).
 *   middle — interior unit (side chrome only).
 *   last   — last unit in a multi-unit group (bottom corners / bottom padding).
 */
export type GroupRole = 'solo' | 'first' | 'middle' | 'last';

// ── RenderUnit ────────────────────────────────────────────────────────────────

/**
 * One virtualized row.
 *
 * `id`        — stable, unique key: `${itemId}#${segmentKey}`.
 *               Must not change across streaming ticks or collapse toggles.
 * `itemId`    — id of the source ChatItem (for scrollToItem, grouping).
 * `groupId`   — usually itemId; could differ for cross-item groups (future).
 * `kind`      — dispatches to UNIT_REGISTRY.
 * `data`      — segment payload; typed per-kind in each UnitDef.
 * `groupRole` — stamped by flatten(); used by UnitRow for chrome.
 * `gapBefore` — space reserved above this unit inside its virtualizer slot.
 *               flatten() resolves every inter-group seam via margin-collapse
 *               (max of adjacent UnitDef margins, falling back to turnGap) and
 *               stamps the result here. Turn boundaries resolve to 8px because
 *               the user message margin (8/8) is >= all other unit margins.
 *               The first group in the transcript gets 0.
 * `chrome`    — optional group chrome carried from the ItemSegmenter, stamped
 *               by flatten(); undefined for solo legacy units.
 */

export type RenderUnit<D = unknown> = {
  id: string;
  itemId: string;
  groupId: string;
  kind: string;
  data: D;
  groupRole: GroupRole;
  gapBefore: number;
  chrome?: GroupChrome;
  /** Visible rows of one speaker utterance share this key across transcript tiers. */
  conversationUtterance?: string;
  /** Agent conversation block ownership; process steps and reply keep one chronological owner. */
  conversationProcessOwner?: string;
  /** The paragraph (段落) this row draws part of, for render-verify (state/rv-marker.ts `ParagraphMarker`). */
  rvParagraph?: { id: string; open: boolean };
  /** The tally this row is revealed by; absent on the tally's own level. */
  toolRun?: string;
  /** Action represented by a revealed process row, before different tool calls share a renderer. */
  processCategory?: import('../state/tool-run').ToolRunCategory;
  /** Nested measured rows owned by a bounded native viewport. */
  children?: readonly RenderUnit[];
  /** One step per held continuation sharing this process header. */
  heldSteps?: readonly string[];
  /** The fold toggles this unit is emitted behind, outermost first (set only under `revealAllFolds`). */
  folds?: readonly FoldGate[];
  /** Dropped by projection and still closing (@@@row-presence). */
  leaving?: true;
  /** Flat children keep the original renderers/virtualization behind one activity header. */
  activityFold?: string;
  /** A row of the exchange that stays on screen while it is folded (a reply's outputs to the viewer): not behind its gate. */
  activityPinned?: true;
  activityEvent?: AgentActivityEvent;
  activityGroup?: AgentActivityGroup;
};

/** A ViewState toggle and the value that must be stored for what sits behind it to be emitted. */
export type FoldGate = { id: string; stored: boolean };

// ── GroupChrome ───────────────────────────────────────────────────────────────

/**
 * Declarative per-group chrome painted by UnitRow around each unit.
 *
 * Used for the multi-unit message group (user-bubble background + inset).
 * Composites (diff / plan / thinking / file-op) are single units and draw
 * their own borders/cards internally, so they do not use GroupChrome.
 *
 * `insetX` — horizontal padding (px) subtracted from the available width
 *             before measure(); also applied as left/right padding in the
 *             rendered row wrapper so the content is visually inset.
 */
export type GroupChrome = {
  insetX?: number;
};

export type SegmentItem = ChatItem | SyntheticItem;

// ── SegmentCtx ────────────────────────────────────────────────────────────────

/**
 * Minimal context available to every `segment()` call.
 *
 * Deliberately small: segment() decides *structure* (which units, which keys),
 * not *geometry* — it never measures. `expanded` is included because collapse
 * state changes the number of units emitted (e.g. expanded plan emits
 * per-entry units; collapsed emits just a preview unit).
 *
 * `caches.parseBlocks` keeps the blocks of the rows last on screen; segmenting parses only the streaming rows, so
 * re-segmenting committed items is cheap even if called on every tick.
 */
export type SegmentCtx = {
  /** Live row presentation. A settled group receives separate, materialized structural inputs. */
  rowPresentation?: SegmentCtx;
  actor?: import('../chat-context').ChatContext['actor'];
  chatName?: import('../chat-context').ChatContext['chatName'];
  chatKind?: import('../chat-context').ChatContext['chatKind'];
  viewerId?: string;
  nativePublicationFailures?: ReadonlySet<string>;
  deliveredMessage?: (id: string) => DeliveryMessagePresentation | undefined;
  /** A chat-folder file's pixel size, once its host has read it (`ChatState.session.setFolderFileSizes`). */
  folderFileSize?: (itemId: string) => { width: number; height: number } | undefined;
  agentConversation?: boolean;
  /** `ChatLayout.phone`. */
  phone?: boolean;
  caches: ChatCaches;
  expanded: (id: string) => boolean;
  active: boolean;
  /** These turns will not change again (the committed tier): work that depends on one turn alone is kept by turn object. */
  settled?: boolean;
  /** Latest logical turn across committed and active tiers; its empty acknowledgement remains visible. */
  latestTurnId?: string;
  plan: () => SessionPlans | null;
  translate: ChatTranslator;
  pendingToolCallIds: () => Set<string>;
  /** A running subagent's text so far, by its launch call; the card itself gets it only when it settles (#2500). */
  liveSubagent?: (toolCallId: string) => { output?: string; reasoning?: string } | undefined;
  /** 这次调用正在等的那条审批请求（计划审批卡拿它画选项）；没在等 ⇒ undefined。 */
  permissionFor?: (toolCallId: string) => AcpPermissionRequest | undefined;
  terminalSnapshot: (terminalId: string) => TerminalState | null;
  /**
   * 这条会话此刻的状态（引擎没装 / 要登录 / 连接断了 …）。
   * 只有**最后一档**（active 档）读它 —— 它是贴在列表末尾的一行，不是历史。
   */
  condition?: () => SessionCondition | null;
  /** The pending prompt's session is still starting: its live line says so. */
  pendingStarting?: () => TurnProcessItem['starting'];
  retrySince?: (turnId: string) => number | undefined;
  /**
   * 此刻还在跑的后台任务,连同那张单子展开着没有。同样只有**最后一档**读它 —— 它贴在列表末尾,不是历史。
   * 一条都没有 ⇒ null。
   */
  backgroundTasks?: () => (BackgroundTasks & { expanded: boolean }) | null;
  /** 某个 `turn-process` 头当前是否展开；缺省一律折叠。 */
  isTurnProcessExpanded?: (processId: string) => boolean;
  /** 读者展开过的对话气泡(`conversationBubbleKey`);它下面的尾行有「收起全文」,决定下一行的间距。 */
  isBubbleExpanded?: (bubbleKey: string) => boolean;
  /** Emit everything behind process headers and tool runs as if open (in-conversation find). */
  revealAllFolds?: boolean;
};

// ── UnitDef ───────────────────────────────────────────────────────────────────

/**
 * Definition of one leaf unit kind.
 *
 * `kind`     — matches the `RenderUnit.kind` dispatch key in UNIT_REGISTRY.
 * `vars`     — typed numeric geometry constants declared once on the def and
 *              threaded into `measure`, `estimate`, and `Render`. Defs that
 *              have not yet been migrated to the Box algebra omit this field.
 * `margin`   — optional vertical margins (px). At every inter-group seam
 *              `flatten()` collapses adjacent margins to max(prev.bottom,
 *              cur.top) and assigns the result to the lower unit's `gapBefore`.
 *              Falls back to `density.turnGap` when absent. Turn boundaries
 *              resolve to 8px via the user message's margin (top: 8, bottom: 8).
 * `estimate` — O(1) height heuristic for off-screen units at setCount.
 *              Falls back to `genericEstimate` when omitted.
 * `measure`  — exact height (px); called only for visible units.
 *              Returns a number — no Measured<L> tree.
 * `Render`   — Solid component; receives `data` (the unit payload), `ctx`,
 *              and `vars` (the def's typed geometry constants).
 */
export type UnitDef<D, V extends Record<string, number> = {}> = {
  kind: string;
  vars?: V;
  margin?: Margin;
  /** Project visible row data once for both the logical measure and the mounted view. */
  prepare?(data: D, caches: ChatCaches): D;
  estimate?(data: D, ctx: MeasureCtx, vars: V): number;
  measure(data: D, ctx: MeasureCtx, vars: V): number;
  Render: Component<{ data: D; ctx: RenderCtx; vars: V }>;
};

// ── ItemSegmenter ─────────────────────────────────────────────────────────────

/**
 * Definition of how one ChatItem kind is split into RenderUnits.
 *
 * `kind`    — matches ChatItem.kind.
 * `chrome`  — optional group chrome applied by UnitRow around each emitted unit.
 * `segment` — pure function: item + ctx → ordered RenderUnit[].
 *             Must return stable ids across streaming ticks.
 *             For single-unit composites (diff / plan / etc.), returns exactly
 *             one unit whose Render handles internal layout.
 */
export type ItemSegmenter = {
  kind: string;
  chrome?: GroupChrome;
  segment(item: SegmentItem, ctx: SegmentCtx): RenderUnit[];
};

// ── Factories ─────────────────────────────────────────────────────────────────

/** Identity factory for UnitDef — enables TypeScript inference. */
export function defineUnit<D, V extends Record<string, number> = {}>(
  def: UnitDef<D, V>
): UnitDef<D, V> {
  return def;
}

// ── unit() helper ─────────────────────────────────────────────────────────────

/**
 * Construct a single RenderUnit with the correct id format.
 *
 * `groupRole` is initialized to 'solo'; `stampGroupRoles` overwrites it after
 * all units in a group have been collected.
 *
 * Usage in a segmenter:
 *   unit('prose', item, block, { key: block.id })
 *   unit('prose', item, block, { key: block.id, gapBefore: PROSE_GAP })
 */
export function unit<D>(
  kind: string,
  item: SegmentItem,
  data: D,
  opts: { key: string; gapBefore?: number }
): RenderUnit<D> {
  return {
    id: `${item.id}#${opts.key}`,
    itemId: item.id,
    groupId: item.id,
    kind,
    data,
    groupRole: 'solo',
    gapBefore: opts.gapBefore ?? 0,
  };
}

type Projection = { field: string; read: (...args: never[]) => unknown; inputs: readonly unknown[] };
const projections = new WeakMap<object, Projection>();

/** A displayed value shared by the renderer, measurement and find. Its inputs can be compared without reading it. */
export function presentedField<T extends object, K extends keyof T & string, A extends unknown[]>(
  record: T, field: K, read: (...args: A) => T[K], args: A, inputs: readonly unknown[] = args,
): T {
  Object.defineProperty(record, field, { enumerable: true, configurable: true, get: () => read(...args) });
  projections.set(record, { field, read, inputs });
  return record;
}

export function projectedToolUnit<T extends SegmentItem, D>(kind: string, source: T, read: (source: T, ctx: SegmentCtx) => D, ctx: SegmentCtx): RenderUnit<D> {
  const presentation = ctx.rowPresentation ?? ctx;
  return presentedField(unit<D>(kind, source, undefined as D, { key: 'self' }), 'data', read, [source, presentation], [source, presentation.caches]);
}

/** Preserve row-scoped reads when adding layout metadata. */
export function withUnitFields<T extends object>(record: T, fields: Partial<T>): T {
  const projection = projections.get(record);
  if (!projection) return { ...record, ...fields };
  const result = Object.defineProperties({}, Object.getOwnPropertyDescriptors(record)) as T;
  Object.assign(result, fields);
  projections.set(result, projection);
  return result;
}

// ── unitReservedHeight ────────────────────────────────────────────────────────

/**
 * Compute the total virtualizer-reserved height for a native unit.
 *
 * Formula: gapBefore + contentH
 *
 * All inter-row spacing lives in `gapBefore` (resolved by flatten() via
 * margin-collapse). No chrome overhead or trailing gap is added.
 *
 * Exported so ChatRoot (estimate / prefetch paths) and UnitRow can share
 * the same formula without duplicating it.
 */
export function unitReservedHeight(unit: RenderUnit, contentH: number): number {
  return unit.gapBefore + contentH;
}

// ── stampGroupRoles ───────────────────────────────────────────────────────────

/**
 * Overwrite the `groupRole` field on a group of units produced by one
 * segmenter call.  Called by flatten() after each item's units are collected,
 * before they are appended to the flat array.
 *
 * A single unit stays 'solo'.  Multiple units get 'first' / 'middle' / 'last'.
 * Mutates in place for performance (units are freshly constructed each call).
 */
export function stampGroupRoles(units: RenderUnit[]): void {
  if (units.length === 0) return;
  if (units.length === 1) {
    units[0].groupRole = 'solo';
    return;
  }
  for (let i = 0; i < units.length; i++) {
    if (i === 0) units[i].groupRole = 'first';
    else if (i === units.length - 1) units[i].groupRole = 'last';
    else units[i].groupRole = 'middle';
  }
}

/** Source-item lookup includes rows inside a native process viewport. */
export function unitContainsItem(unit: RenderUnit | undefined, id: string): boolean {
  return !!unit && (unit.itemId === id || !!unit.children?.some(child => unitContainsItem(child, id)));
}

/** Include nested leaf ids in the committed tier's source-navigation index. */
export function* unitItemIds(unit: RenderUnit): IterableIterator<string> {
  yield unit.itemId;
  for (const child of unit.children ?? []) yield* unitItemIds(child);
}

/**
 * @@@stable-active-units — the running turn is segmented again on every update, so every unit comes out as a new object.
 * Keyed lists (`<For>`) remount on identity, and an update would rebuild and re-measure every step of the turn: per
 * update O(steps), per turn O(steps²) (a long live turn froze the renderer). A unit whose content did not change keeps
 * the previous tick's object, so only the units that changed move. Nested `children` are kept first, in place (they
 * are this tick's fresh arrays), so an unchanged step inside a growing step list keeps its object too.
 */
export function keepUnchangedUnits(previous: readonly RenderUnit[], next: RenderUnit[]): RenderUnit[] {
  if (previous.length === 0) return next;
  const before = new Map<string, RenderUnit>();
  const index = (units: readonly RenderUnit[]) => {
    for (const unit of units) {
      before.set(unit.id, unit);
      if (unit.children) index(unit.children);
    }
  };
  index(previous);
  const keep = (unit: RenderUnit): RenderUnit => {
    const old = before.get(unit.id);
    if (old === unit) return old;
    if (unit.children) {
      const children = unit.children as RenderUnit[];
      for (let i = 0; i < children.length; i++) children[i] = keep(children[i]);
    }
    return old && sameValue(old, unit) ? old : unit;
  };
  return next.map(keep);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  // Opaque values (Maps, dates, host objects) only match by identity.
  if (!Array.isArray(a) && (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype)) return false;
  const left = projections.get(a), right = projections.get(b);
  if (left || right) {
    if (!left || !right || left.field !== right.field || left.read !== right.read || !sameValue(left.inputs, right.inputs)) return false;
  }
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && ((left && key === left.field) || sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])));
}
