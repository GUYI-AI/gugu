/** @jsxImportSource solid-js */
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { CONVERSATION_PREVIEW_MAX_H, ROW_INSET_X } from '@session-chat/components/engine/row-metrics';
import type { MeasureCtx } from '@session-chat/core/define';
import { defineUnit, type RenderUnit, type UnitDef } from '@session-chat/core/units';
import { ProcessIcon } from './ProcessIcon';
import * as styles from './process-steps.css';
import { paragraphAttributes } from '@session-chat/state/rv-marker';
import { ThemeContext } from '@session-chat/components/contexts/ThemeContext';
import { runLogType } from '../message/conversation-body';
import { processChildTheme, PROCESS_CHILD_X, PROCESS_TEXT_X, surfaceOf, PROCESS_CHILD_ROW_H, PROCESS_CHILD_GAP, PROCESS_CHILD_PANEL_PAD, PROCESS_CHILD_PANEL_LINES } from '../message/conversation-body-theme';

type ProcessSteps = { id: string; live: boolean; units: readonly RenderUnit[] };
type Registry = Record<string, UnitDef<unknown, Record<string, number>>>;
/** The window is as wide as the reply under it (conversationColumnWidth). */
const widthRatio = (ctx: MeasureCtx) => ctx.theme.layout.phone ? 1 : .86;
const followThreshold = 24;
/** A hook's card under the row above it, measured from that row's text. */
const CARD_GAP = 8;

/** Registry supplied lazily: leaves keep their own exact measure and render contracts. */
export function createProcessStepsUnitDef(registry: () => Registry) {
  /** A row an opened tally reveals: everything that is neither the agent's own words nor a tally. */
  const isChild = (unit: RenderUnit) => unit.toolRun !== undefined;
  /** A compaction is a line of the tally's own level: same edge. */
  const insetOf = (unit: RenderUnit) => unit.kind === 'compaction-step' ? ROW_INSET_X : unit.chrome?.insetX ?? 0;
  const childContext = (unit: RenderUnit, ctx: MeasureCtx): MeasureCtx => isChild(unit)
    ? { ...ctx, theme: processChildTheme(ctx), width: Math.max(0, ctx.width * widthRatio(ctx) - PROCESS_CHILD_X[surfaceOf(ctx)]) }
    : { ...ctx, width: Math.max(0, ctx.width * widthRatio(ctx) - 2 * insetOf(unit)) };
  const gapOf = (unit: RenderUnit, ctx: MeasureCtx) => isChild(unit) ? unit.kind === 'message' ? CARD_GAP - runLogType(ctx.theme.layout.phone).rowPadY : PROCESS_CHILD_GAP[surfaceOf(ctx)] : unit.gapBefore;
  const varsOf = (unit: RenderUnit, def: UnitDef<unknown, Record<string, number>>, ctx: MeasureCtx) => {
    if (!isChild(unit) || !def.vars) return def.vars ?? {};
    const rowH = PROCESS_CHILD_ROW_H[surfaceOf(ctx)];
    return 'rowH' in def.vars ? { ...def.vars, rowH, panelPad: PROCESS_CHILD_PANEL_PAD, panelMaxLines: PROCESS_CHILD_PANEL_LINES[surfaceOf(ctx)] } : { ...def.vars, headerH: rowH };
  };
  const height = (unit: RenderUnit, ctx: MeasureCtx) => {
    const def = registry()[unit.kind];
    return gapOf(unit, ctx) + def.measure(unit.data, childContext(unit, ctx), varsOf(unit, def, ctx));
  };
  /**
   * The viewport is capped, so only the newest rows up to the cap decide its height. Summing every step re-measured the
   * whole live turn on each update (O(steps) per update); from the newest end the work stops at the cap.
   */
  const cappedHeight = (data: ProcessSteps, ctx: MeasureCtx) => {
    let sum = 0;
    for (let i = data.units.length - 1; i >= 0 && sum < CONVERSATION_PREVIEW_MAX_H; i--) sum += height(data.units[i], ctx);
    return Math.min(CONVERSATION_PREVIEW_MAX_H, sum);
  };
  return defineUnit<ProcessSteps>({
    kind: 'conversation-process-steps', margin: { top: 0, bottom: 0 },
    estimate: () => CONVERSATION_PREVIEW_MAX_H,
    measure: cappedHeight,
    Render(props) {
      const commands = useCommands();
      let viewport!: HTMLDivElement;
      let disposed = false;
      const [scrolled, setScrolled] = createSignal(false);
      const [more, setMore] = createSignal(false);
      /** The row just opened, until what it opened has been laid out. */
      let opened: { id: string; bottom: number; height: number } | undefined;
      /** The reader is on a row they opened: new steps wait below until they close it or scroll on. */
      let reading = false;
      const resume = () => { opened = undefined; reading = false; };
      let readingId = '';
      let readingTop = 0;
      const readingRow = () => viewport.querySelector<HTMLElement>(`[data-collapse-id="${CSS.escape(readingId)}"]`);
      const topOf = (row: HTMLElement) => row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      const noteOpened = (event: MouseEvent) => {
        const toggle = (event.target as HTMLElement).closest<HTMLElement>('[data-collapse-id]');
        const row = toggle?.closest<HTMLElement>('[data-process-step]');
        if (!row) return;
        reading = toggle!.getAttribute('aria-expanded') !== 'true';
        readingId = toggle!.dataset.collapseId!;
        readingTop = topOf(toggle!);
        opened = reading ? { id: toggle!.dataset.collapseId!, bottom: row.offsetTop + row.offsetHeight, height: viewport.scrollHeight } : undefined;
      };
      const revealOpened = () => {
        if (!opened) return;
        const row = viewport.querySelector<HTMLElement>(`[data-collapse-id="${CSS.escape(opened.id)}"]`)?.closest<HTMLElement>('[data-process-step]');
        if (!row) return;
        const grown = viewport.scrollHeight - opened.height;
        if (grown <= 0) return;
        const { bottom } = opened;
        opened = undefined;
        const above = row.offsetTop + (parseFloat(getComputedStyle(row).paddingTop) || 0) - 24 - viewport.scrollTop;
        const by = above < 0 ? above : Math.max(0, Math.min(above, bottom + grown + 8 - viewport.scrollTop - viewport.clientHeight));
        // Less than a row more to see is not worth moving the line just clicked.
        if (by < 0 || by >= PROCESS_CHILD_ROW_H[surfaceOf(ctx())]) viewport.scrollTo({ top: viewport.scrollTop + by, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      };
      const ctx = () => props.ctx.measureCtx!();
      const memoryKey = () => `${props.data.id}:${props.data.live ? 'live' : 'done'}`;
      const total = createMemo(() => cappedHeight(props.data, ctx()));
      const remember = () => {
        if (disposed || !viewport.isConnected) return;
        const memory = ctx().caches.processScrollPositions;
        memory.set(memoryKey(), { top: viewport.scrollTop,
          atEnd: !reading && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < followThreshold });
        const row = reading && readingRow();
        if (row) readingTop = topOf(row);
        setScrolled(viewport.scrollTop > 0);
        setMore(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 1);
      };
      createEffect(() => {
        const key = memoryKey();
        const live = props.data.live;
        const memory = ctx().caches.processScrollPositions;
        // New steps arrive below the cap too: follow the steps, not only the capped height.
        void props.data.units;
        total();
        const previous = memory.get(key);
        // Child DOM and the capped height must update before writing scrollTop.
        queueMicrotask(() => {
          if (disposed || !viewport?.isConnected || key !== memoryKey()) return;
          if (reading) {
            // What lands above the row being read moves the list under it, not the row.
            const row = readingRow();
            const moved = row && !opened ? topOf(row) - readingTop : 0;
            if (Math.abs(moved) > 1) viewport.scrollTop += moved;
            return remember();
          }
          viewport.scrollTop = live && (!previous || previous.atEnd) ? viewport.scrollHeight : previous?.top ?? 0;
          remember();
        });
      });
      onCleanup(() => { disposed = true; });
      return <div class={styles.root} style={{ width: `${widthRatio(ctx()) * 100}%` }}>
        <div ref={viewport} class={styles.viewport} data-slot="conversation-process-steps" data-process-id={props.data.id} data-live={props.data.live}
          style={{ height: `${total()}px` }} onScroll={remember} on:wheel={{ passive: true, handleEvent: resume }} on:touchmove={{ passive: true, handleEvent: resume }} on:click={{ capture: true, handleEvent: noteOpened }}>
          <div ref={el => { const seen = new ResizeObserver(() => { revealOpened(); remember(); }); seen.observe(el); onCleanup(() => seen.disconnect()); }}>
          <For each={props.data.units}>{unit => {
            const def = () => registry()[unit.kind];
            const inset = () => insetOf(unit);
            return <div data-process-step data-item-id={unit.itemId} data-row-kind={unit.kind} {...paragraphAttributes(unit.rvParagraph)}
              classList={{ 'msg-src-flash': commands().flashMessageId === unit.itemId }}
              data-process-child={isChild(unit) ? '' : undefined}
              class={isChild(unit) ? styles.child : undefined}
              style={isChild(unit) ? { 'padding-top': `${gapOf(unit, ctx())}px`, 'padding-left': `${PROCESS_CHILD_X[surfaceOf(ctx())]}px` }
                : { 'padding-top': `${unit.gapBefore}px`, 'padding-inline': `${inset()}px`, 'margin-left': inset() ? `${PROCESS_TEXT_X[surfaceOf(ctx())] - inset()}px` : undefined }}>
              <Show when={isChild(unit)} fallback={<Dynamic component={def().Render} data={unit.data} vars={def().vars ?? {}}
                ctx={{ viewState: props.ctx.viewState, measureCtx: () => childContext(unit, ctx()) }} />}>
                <Show when={unit.processCategory}>{category =>
                  <ProcessIcon category={category()} height={PROCESS_CHILD_ROW_H[surfaceOf(ctx())]} />
                }</Show>
                <ThemeContext.Provider value={() => processChildTheme(ctx())}>
                  <Dynamic component={def().Render} data={unit.data} vars={varsOf(unit, def(), ctx())}
                    ctx={{ viewState: props.ctx.viewState, measureCtx: () => childContext(unit, ctx()) }} />
                </ThemeContext.Provider>
              </Show>
            </div>;
          }}</For>
          </div>
        </div>
        <div class={styles.fade} data-slot="conversation-process-top-fade" aria-hidden="true"
          style={{ opacity: scrolled() ? 1 : 0 }} />
        <div class={styles.fadeBottom} data-slot="conversation-process-bottom-fade" aria-hidden="true"
          style={{ opacity: more() ? 1 : 0 }} />
      </div>;
    },
  });
}
