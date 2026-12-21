/** @jsxImportSource solid-js */
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { defineUnit } from '@session-chat/core/units';
import { runningText } from '@session-chat/styles/effects.css';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useChatTranslator } from '@session-chat/localization';
import type { AgentActivityGroup } from '@session-chat/state/agent-activity';
import { activitySpaces, activityTotals } from '@session-chat/state/activity-summary';
import * as styles from './activity.css';
import { activityLabel } from './activity-label';
import { ACTIVITY_METRICS } from './activity-metrics';
import { rowTranslator } from '../readable-label';

export const activityUnitDef = defineUnit<AgentActivityGroup>({
  kind: 'agent-activity', margin: { top: 8, bottom: 8 }, estimate: () => ACTIVITY_METRICS.height, measure: (data, ctx) => activityLabel(data, rowTranslator(ctx), ctx).height,
  Render(props) {
    const commands = useCommands(), t = useChatTranslator();
    const summary = createMemo(() => activityTotals(props.data, t));
    const label = createMemo(() => props.ctx.measureCtx ? activityLabel(props.data, t, props.ctx.measureCtx()) : undefined);
    const [visible, setVisible] = createSignal(false);
    const [selected, select] = createSignal<string>();
    let toggle!: HTMLButtonElement, preview!: HTMLDivElement, trigger!: HTMLButtonElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => clearTimeout(timer);
    const close = () => {
      cancel();
      if (preview.matches(':popover-open')) preview.hidePopover();
      document.removeEventListener('scroll', scroll, true);
      setVisible(false);
      select(undefined);
    };
    const leave = () => { cancel(); timer = setTimeout(close, 240); };
    const place = () => {
      const r = trigger.getBoundingClientRect();
      const w = preview.offsetWidth;
      preview.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + (r.width - w) / 2)) + 'px';
      const below = innerHeight - r.bottom > r.top;
      preview.style.maxHeight = Math.max(90, Math.min(420, (below ? innerHeight - r.bottom : r.top) - 12)) + 'px';
      preview.style.top = below ? r.bottom + 4 + 'px' : 'auto';
      preview.style.bottom = below ? 'auto' : innerHeight - r.top + 4 + 'px';
    };
    const show = () => {
      cancel();
      document.addEventListener('scroll', scroll, true);
      setVisible(true);
      if (!preview.matches(':popover-open')) preview.showPopover();
      place();
    };
    const scroll = (e: Event) => { if (visible() && !preview.contains(e.target as Node)) close(); };
    onCleanup(() => { cancel(); document.removeEventListener('scroll', scroll, true); });
    const expanded = () => props.ctx.viewState.isCollapsed(props.data.id);
    const live = () => props.data.events.some(event => event.live);
    return <div class={styles.row} data-agent-activity={props.data.id} data-live={live()} data-expanded={expanded()}
      style={{ height: `${label()?.height ?? ACTIVITY_METRICS.height}px` }}
      data-activity-read-ids={!expanded() ? JSON.stringify(props.data.messageIds ?? []) : undefined}>
      <button type="button" ref={toggle} class={styles.toggle} data-collapse-id={props.data.id} aria-expanded={expanded()}
        aria-label={t(expanded() ? 'transcript.activityCollapse' : 'transcript.activityExpand', { summary: summary() })} />
      <span class={styles.inline}>
        <svg class={styles.icon} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m9.5 17-5-5 5-5m-5 5h10c1.667 0 5 1 5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
        <button type="button" ref={trigger} class={styles.previewButton} data-activity-preview="" classList={{ [runningText]: live() }}
          aria-label={summary()} aria-expanded={visible()} aria-haspopup="dialog" onClick={show}
          onPointerEnter={e => { if (e.pointerType === 'mouse') { cancel(); timer = setTimeout(show, 260); } }}
          onPointerLeave={e => { if (e.pointerType === 'mouse') leave(); }}>
          <For each={label()?.lines ?? [{ parts: [summary()], hanging: '' }]}>{line =>
            <span class={styles.line}>{line.parts.map(p => typeof p === 'string' ? p : p.label).join('')}<span class={styles.hanging}>{line.hanging}</span></span>
          }</For>
        </button>
        <svg class={styles.chevron} style={{ transform: expanded() ? 'rotate(90deg)' : undefined }} viewBox="0 0 12 12" aria-hidden="true"><path d="m4 2.5 3.5 3.5L4 9.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </span>
      <div ref={preview} popover="auto" role="dialog" aria-label={t('transcript.activityPreview')} class={styles.preview}
        onPointerEnter={cancel} onPointerLeave={e => { if (e.pointerType === 'mouse') leave(); }}
        on:toggle={() => { if (!preview.matches(':popover-open')) close(); }}>
        <Show when={visible()}>
          <For each={activitySpaces(props.data)}>{entry => <div>
            <button type="button" class={styles.entry} aria-label={entry.space.name} data-activity-target={entry.space.id}
              aria-expanded={selected() === entry.space.id}
              onPointerEnter={e => { if (e.pointerType === 'mouse') { select(entry.space.id); } }}
              onClick={() => { select(entry.space.id); }}>
              <strong>{entry.space.name}</strong> · {entry.rows.length}
              <span class={styles.snippet}>{entry.rows.at(-1)?.text}</span>
            </button>
            <Show when={selected() === entry.space.id}>
              <For each={entry.rows}>{row => <button type="button" class={styles.entry} data-activity-message=""
                onClick={() => { close(); commands().onOpenSender?.(row.target); }}>
                <span class={styles.snippet}>{entry.space.name} · {t(row.sent ? 'transcript.activityOut' : 'transcript.activityIn')}</span>
                {row.text || entry.space.name}
              </button>}</For>
            </Show>
          </div>}</For>
          <button type="button" class={styles.entry} onClick={() => { close(); toggle.click(); }}>
            {t(expanded() ? 'transcript.activityCollapse' : 'transcript.activityExpand', { summary: t('transcript.activityDetails') })}
          </button>
        </Show>
      </div>
    </div>;
  },
});
