/** @jsxImportSource solid-js */
import { commandPreview } from '@session-chat/lib/command-preview';
import { srOnly } from '../message/message.css';
import { Show } from 'solid-js';
import { defineUnit } from '@session-chat/core/units';
import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage, ToolNode } from '@session-chat/model';
import type { ChatTranslator } from '@session-chat/localization';
import { IconCheck, IconX } from '@session-chat/components/primitives/icons';
import * as styles from './conversation-step.css';
import { tallyToolRun, toolRunLabel, type ToolRunCategory } from '@session-chat/state/tool-run';
import { toolStepDetail as stepDetail } from '@session-chat/lib/tool-step-detail';
import { ConversationTextBody, conversationTextBodyHeight, conversationTextKey } from '../message/ConversationNarration';
import { measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';
import { chevron, chevronExpanded } from '@session-chat/components/primitives/collapse-header.css';
import { ToolPayloadPanel } from '../tools/tool/Tool';
import { layoutToolPayload, toolPayloadGeometry } from '../tools/tool/tool.layout';
import { toolPanel } from '../tools/tool/tool.css';
import { PROCESS_CHILD_PANEL_LINES, PROCESS_CHILD_PANEL_PAD, PROCESS_CHILD_ROW_H, surfaceOf } from '../message/conversation-body-theme';
import { conversationTextWidth } from '../message/conversation-text-overflow';
import { CollapseHeader } from '@session-chat/components/primitives/CollapseHeader';
import { activateToolRow, toolActivationNames } from '@session-chat/lib/tool-activation';

/** One step is an act, not a count of one: 「运行 …」, ❌ 「命令 1 条 …」. */
const VERBS: Partial<Record<ToolRunCategory, Parameters<ChatTranslator>[0]>> = { execute: 'transcript.step.run', read: 'transcript.step.read', search: 'transcript.step.search', edit: 'transcript.step.edit', fetch: 'transcript.step.fetch' };
function stepVerb(item: Step, translate: ChatTranslator): string {
  const tally = tallyToolRun([item], true);
  const key = VERBS[Object.keys(tally)[0] as ToolRunCategory];
  return key ? translate(key) : toolRunLabel(tally, translate);
}

type Step = Exclude<ToolNode, { kind: 'tool-group' }>;
type ConversationStepData = Step & { actionLabel: string; stateLabel: string | null };
export const groupedAction = (item: Step) => ['execute-tool-call', 'search-tool-call', 'read-tool-call', 'patch-tool-call', 'web-fetch-tool-call'].includes(item.kind);
const completion = (item: Step) => item.kind === 'subagent-done-tool-call' || item.kind === 'background-command-done-tool-call';
function stepText(item: Step): ChatMessage {
  const text = completion(item) ? [...new Set([item.title, 'summary' in item ? item.summary : undefined].filter(Boolean))].join('\n\n') : stepDetail(item) ?? '';
  return { kind: 'message', id: item.id, role: 'assistant', text };
}
function stateLabel(item: Step, translate: ChatTranslator): string | null {
  // A launch row is the call, not the subagent (owner 2026-09-06, `Subagent.tsx`): how the subagent ended is said by its
  // own done row, so completed / failed / stopped never follow 「启动」. `lost` gets no done row, so its word stays here.
  if (item.kind === 'spawn-subagent-tool-call') {
    if (item.agentStatus === 'lost') return translate('transcript.subagentLost');
    if (item.status === 'done' && (!item.agentStatus || item.agentStatus === 'running')) return translate('transcript.processStepBackground');
  }
  if (item.kind === 'execute-tool-call' && item.backgroundTaskId) return translate(item.backgroundTaskDone ? 'transcript.completed' : 'transcript.processStepBackground');
  return null;
}
/** Localized labels are shared by measurement and rendering. */
export function conversationStepData(item: Step, translate: ChatTranslator): ConversationStepData {
  const prefix = item.kind === 'background-command-done-tool-call' ? 'command' : 'subagent';
  const outcome = completion(item) && 'outcome' in item ? item.outcome : undefined;
  const actionLabel = completion(item) ? translate(`transcript.${prefix}${outcome === 'stopped' ? 'Stopped' : outcome !== 'completed' ? 'Failed' : 'Done'}`)
    : stepVerb(item, translate);
  return { ...item, actionLabel, stateLabel: stateLabel(item, translate) };
}
/** A path's telling part is its end: the folder and the file. The whole path is one click (and the tooltip) away. */
export function shownDetail(item: Step): string | undefined {
  const raw = stepDetail(item)?.trim();
  const text = item.kind === 'execute-tool-call' && raw ? commandPreview(raw) : raw;
  // A line cannot hold a script: joined up, its lines would read as one command they are not.
  // The line shown is the first that does something: a leading comment says why, not what.
  if (text?.includes('\n')) {
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    return `${lines.find(line => !line.startsWith('#')) ?? lines[0]} …`;
  }
  if (item.kind !== 'read-tool-call' || !text) return text;
  const parts = text.split('/').filter(Boolean);
  return text.startsWith('/') && parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : text;
}
/** The switch of what opens under a step. A call's is its own id, as on the tool row it becomes once it has printed something. */
export const stepDisclosureKey = (item: ConversationStepData) => completion(item) ? conversationTextKey(item.id) : item.id;

function canExpand(item: ConversationStepData, ctx: MeasureCtx): boolean {
  if (completion(item)) return !!stepText(item).text.trim();
  const text = stepDetail(item);
  if (!text?.trim()) return false;
  if (shownDetail(item) !== text.trim()) return true;
  const width = ctx.width - 28 - conversationTextWidth(item.actionLabel, ctx, 13)
    - (item.stateLabel ? 8 + conversationTextWidth(item.stateLabel, ctx, 12) : 0);
  return measureNaturalWidth(prepareWithSegments(text, ctx.theme.fonts.code.font, { whiteSpace: 'pre-wrap' })) > Math.max(0, width);
}

const NOTICE_TYPE = { size: 13, lineHeight: 20, inset: 0 };
/** What the line has no room for, in the box a command's output opens in. */
function detailPanel(item: ConversationStepData, ctx: MeasureCtx) {
  const text = completion(item) ? undefined : stepDetail(item);
  if (!text || !canExpand(item, ctx) || !ctx.isCollapsed(stepDisclosureKey(item))) return null;
  const sections = layoutToolPayload({ id: item.id, status: 'done', request: text, shell: item.kind === 'execute-tool-call' ? 'command' : 'plain' },
    ctx.width - 2 * PROCESS_CHILD_PANEL_PAD, ctx.theme.fonts, true);
  return toolPayloadGeometry(sections, ctx.theme.fonts.code.lineHeight, { panelMaxLines: PROCESS_CHILD_PANEL_LINES[surfaceOf(ctx)], panelPad: PROCESS_CHILD_PANEL_PAD });
}
const stepHeight = (ctx: MeasureCtx) => PROCESS_CHILD_ROW_H[surfaceOf(ctx)];

/** Prototype toolRow(): an action stays whole; only clipped details have a disclosure. */
export const conversationStepUnitDef = defineUnit<ConversationStepData, Record<string, never>>({
  kind: 'conversation-step', margin: { top: 0, bottom: 0 }, vars: {},
  measure: (item, ctx) => {
    const panel = detailPanel(item, ctx);
    return stepHeight(ctx) + (panel ? panel.panelH + 2 * PROCESS_CHILD_PANEL_PAD + 4 : completion(item) ? conversationTextBodyHeight(stepText(item), ctx, canExpand(item, ctx), NOTICE_TYPE) : 0);
  },
  Render(props) {
    const notice = () => completion(props.data);
    const failed = () => props.data.status === 'error' || ('outcome' in props.data && props.data.outcome !== 'completed');
    const detail = () => stepDetail(props.data);
    const text = () => stepText(props.data);
    const expandable = () => !!props.ctx.measureCtx && canExpand(props.data, props.ctx.measureCtx());
    const expanded = () => props.ctx.viewState.isCollapsed(stepDisclosureKey(props.data));
    const targets = () => toolActivationNames(props.data);
    return <div class={styles.row} data-conversation-step={props.data.id} onClick={event => activateToolRow(event, targets())}>
      <Show when={notice()} fallback={
      <button type="button" class={styles.step} style={{ height: `${stepHeight(props.ctx.measureCtx!())}px`, 'font-size': `${props.ctx.measureCtx!().theme.config.roles.body.size}px`, 'line-height': `${props.ctx.measureCtx!().theme.fonts.body.lineHeight}px` }} data-collapse-id={expandable() ? stepDisclosureKey(props.data) : undefined}
        data-collapse-anchor={props.data.id} aria-expanded={expandable() ? expanded() : undefined} disabled={!expandable() && targets().length === 0}>
      <span class={styles.slot} aria-hidden="true"><Show when={notice() || failed()}><Show when={!failed()} fallback={<IconX />}><IconCheck /></Show></Show></span>
        <span class={groupedAction(props.data) && detail()?.trim() ? srOnly : styles.name}>{props.data.actionLabel}</span><Show when={detail()}>{value => <code class={styles.detail} title={value()}>{shownDetail(props.data)}</code>}</Show>
        <Show when={expandable()}><span class={chevron} classList={{ [chevronExpanded]: expanded() }} style={{ order: 2, 'margin-left': '-4px' }} aria-hidden="true">›</span></Show>
        <Show when={props.data.stateLabel}>{value => <span class={styles.status}>{value()}</span>}</Show>
      </button>
      }>
        <CollapseHeader id={stepDisclosureKey(props.data)} anchorId={props.data.id} height={stepHeight(props.ctx.measureCtx!())}
          collapsible={expandable()} expanded={expanded()}>{props.data.actionLabel}</CollapseHeader>
      </Show>
      <Show when={props.ctx.measureCtx && detailPanel(props.data, props.ctx.measureCtx())}>{panel =>
        <div class={toolPanel} style={{ padding: `${PROCESS_CHILD_PANEL_PAD}px` }}><ToolPayloadPanel payload={panel()} codeLineH={props.ctx.measureCtx!().theme.fonts.code.lineHeight} /></div>}</Show>
      <Show when={notice()}><ConversationTextBody data={text()} ctx={props.ctx} canExpand={expandable()} type={NOTICE_TYPE} /></Show>
    </div>;
  },
});
