/** @jsxImportSource solid-js */
import { ROW_H } from '@session-chat/components/engine/row-metrics';
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { SegmentCtx } from '@session-chat/core/units';
import { defineUnit } from '@session-chat/core/units';
import { pxTokens } from '@session-chat/styles/px-tokens';
import { assignInlineVars } from '@vanilla-extract/dynamic';
import { createEffect, createMemo, onCleanup } from 'solid-js';
import { toolCallLabel } from '@gugu/session-core/acp/client';
import type { ChatToolCall, ToolNode } from '@session-chat/model';
import { deriveToolInputSummary } from '@gugu/session-core/session-record/tool-input-summary';
import { Tool } from './Tool';
import { toolRoot, toolVars, type ToolStyleVars } from './tool.css';
import { toolActivationNames } from '@session-chat/lib/tool-activation';
import { isPhoneFileRead, phoneReadFile } from '@session-chat/state/tool-run';
import { useCaches } from '@session-chat/components/contexts/CachesContext';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import {
  hasToolPayload,
  layoutToolPayload,
  toolDisclosedResult,
  toolFailureText,
  toolPayloadGeometry,
  type ToolPayloadGeometry,
  type ToolPayloadItem,
} from './tool.layout';

function toolRowName(item: ToolNode, translate: SegmentCtx['translate']): string {
  switch (item.kind) {
    case 'search-tool-call': return translate('transcript.search');
    case 'mcp-tool-call': return translate(isPhoneFileRead(item) ? 'transcript.read' : 'transcript.mcp');
    case 'web-fetch-tool-call': return translate('transcript.fetch');
    case 'spawn-subagent-tool-call': return translate('transcript.subagent');
    // Outcome belongs in the label. The status describes delivery of the completion notice.
    case 'subagent-done-tool-call':
      return translate(item.outcome === 'failed' ? 'transcript.subagentFailed'
        : item.outcome === 'stopped' ? 'transcript.subagentStopped' : 'transcript.subagentDone');
    case 'background-command-done-tool-call':
      return translate(item.outcome === 'failed' ? 'transcript.commandFailed'
        : item.outcome === 'stopped' ? 'transcript.commandStopped' : 'transcript.commandDone');
    // ACP updates can arrive before a title. Use the localized tool label until a name arrives.
    case 'unknown-tool-call': return item.name || translate('transcript.tool');
    case 'tool-group': return item.label;
    default: return translate('transcript.tool');
  }
}

function toolRowInputSummary(item: ToolNode, translate: SegmentCtx['translate']): string | undefined {
  switch (item.kind) {
    case 'search-tool-call': return `${item.query}${item.matchCount !== undefined ? ` (${item.matchCount} matches)` : ''}`;
    // The file is the argument, which the row already falls back to.
    case 'mcp-tool-call': return isPhoneFileRead(item) ? undefined : toolCallLabel(item);
    case 'web-fetch-tool-call': return item.pageTitle ?? item.url;
    case 'spawn-subagent-tool-call': return item.background ? translate('transcript.background', { name: item.name }) : item.name;
    // A completion without a display name has no summary. Internal IDs aren't user-facing names.
    case 'subagent-done-tool-call':
    case 'background-command-done-tool-call':
      return item.name || undefined;
    // ACP tool kinds such as `other` describe the protocol and are not argument summaries.
    default: return 'toolCallId' in item ? item.inputSummary : undefined;
  }
}

export function toolFromItem(item: ToolNode, ctx: SegmentCtx): ChatToolCall {
  const base = 'toolCallId' in item ? item : null;
  const name = toolRowName(item, ctx.translate);
  const inputSummary = toolRowInputSummary(item, ctx.translate);

  // 供应商没给摘要时,从它交给工具的参数现推一行(#4981)。
  //
  // ACP 的 kind 枚举只有 8 个值,`Skill` / `EnterPlanMode` / 所有 `mcp__*` 都不在其中,
  // 一律落进 `unknown-tool-call` ⇒ 行上只剩一个原始函数名,导航去了哪个网址、用了哪个
  // skill 全看不见。而参数一直都在(真机上量过:18 行工具展开后 14 行带着干净的
  // rawInput),只是藏在一次点击之后。
  //
  // ⚠️ 兜底,不是替代:供应商自己说的话优先,这里只在它没说时补位。
  const resolvedSummary = inputSummary ?? deriveToolInputSummary(base?.rawInput);
  const file = item.kind === 'mcp-tool-call' ? phoneReadFile(item) : undefined;
  // `outputText` before `rawOutput`: content blocks are the channel the provider
  // meant to be read, rawOutput is whatever the vendor happened to return.
  //
  // On a failed call this same text IS the failure reason — ACP carries it in
  // the content of the failing `tool_call_update` and has no separate error
  // field on a tool call, so there is nothing here to map onto `ChatToolCall.error`
  // and nothing sets it on the product path. tool.layout re-slots this text into
  // the failure section when the status says the call failed; that is the only
  // reason a red row has anything to show.
  const result = base ? (base.outputText ?? base.rawOutput) : undefined;
  const toolNames = toolActivationNames(item);
  return {
    kind: 'tool',
    id: item.id,
    ...(base?.trimmedChars ? { transportNote: ctx.translate('transcript.outputTrimmed', { chars: base.trimmedChars }) } : {}),
    name,
    ...(toolNames.length ? { toolNames } : {}),
    status: 'status' in item ? item.status : 'done',
    awaitingPermission: base ? ctx.pendingToolCallIds().has(base.toolCallId) : false,
    ...(file ? { file } : { inputSummary: resolvedSummary }),
    ...(base?.rawInput !== undefined ? { request: base.rawInput } : {}),
    ...(result !== undefined ? { result } : {}),
  };
}

type ToolVars = {
  /** Fixed height (px) of the header row. */
  rowH: number;
  /** Max visual lines a disclosed payload section shows before it scrolls. */
  panelMaxLines: number;
  /** Padding around the disclosed payload (0: it sits bare under the row). */
  panelPad?: number;
};

const TOOL_VARS: ToolVars = {
  rowH: ROW_H,
  panelMaxLines: 12,
};

/**
 * Panel geometry for the current collapse state, or null when there is nothing
 * to show. Collapse is a Lane A input, so this is a pure function of the same
 * MeasureCtx the engine hands `measure` — which is what keeps the reserved
 * height and the painted height the same number through a toggle.
 *
 * The collapsed state is not an early return here even though every slot is now
 * gated on it: `layoutToolPayload` takes the expanded flag and decides per slot,
 * so which sections a state shows lives in one place instead of being split
 * between a guard here and a loop there. A collapsed row lays out to zero
 * sections and gets `null` from the length check below, which is the same answer
 * a guard would have given a line earlier.
 */
export function toolPayloadFor(
  item: ToolPayloadItem,
  ctx: MeasureCtx,
  vars: ToolVars = TOOL_VARS
): ToolPayloadGeometry | null {
  const sections = layoutToolPayload(item, ctx.width - 2 * (vars.panelPad ?? 0), ctx.theme.fonts, ctx.expanded(item.id));
  if (sections.length === 0) return null;
  return toolPayloadGeometry(sections, ctx.theme.fonts.code.lineHeight, vars);
}

const panelChromeH = (vars: ToolVars) => vars.panelPad ? 2 * vars.panelPad + 4 : 0;

function toolUnitH(item: ChatToolCall, ctx: MeasureCtx, vars: ToolVars): number {
  const payload = toolPayloadFor(item, ctx, vars);
  return vars.rowH + (payload ? payload.panelH + panelChromeH(vars) : 0);
}

function ToolUnitRender(props: { data: ChatToolCall; ctx: RenderCtx; vars: ToolVars }) {
  const mCtx = () => props.ctx.measureCtx?.();
  // Inverted semantics: stored "collapsed" bool = "expanded".
  const isExpanded = () => props.ctx.viewState.isCollapsed(props.data.id);

  const payload = createMemo<ToolPayloadGeometry | null>(() => {
    const ctx = mCtx();
    if (!ctx) return null;
    return toolPayloadFor(props.data, ctx, props.vars);
  });

  // Derived from the same memo the panel renders from, not from a second call to
  // toolUnitH: two independent computations of one height is exactly the desync
  // `toolRoot { overflow: hidden }` exists to survive.
  const totalH = () => props.vars.rowH + (payload() ? payload()!.panelH + panelChromeH(props.vars) : 0);
  const codeLineH = () => mCtx()?.theme.fonts.code.lineHeight ?? 0;

  const caches = useCaches();
  const commands = useCommands();
  // The host reads the file while this row shows it, as it does for a file a message links.
  createEffect(() => {
    const shown = props.data.file && commands().onFileLinksShown?.([props.data.file]);
    if (shown) onCleanup(shown);
  });

  const styleVars = (): ToolStyleVars => ({ rowH: props.vars.rowH, height: totalH() });

  return (
    <div
      class={toolRoot}
      data-slot="tool-call"
      style={assignInlineVars(toolVars, pxTokens(styleVars()))}
    >
      <Tool
        item={props.data}
        summary={props.data.file ? caches.fileName(props.data.file) : props.data.inputSummary}
        collapsible={hasToolPayload(props.data)}
        expanded={isExpanded()}
        payload={payload()}
        panelPad={props.vars.panelPad}
        codeLineH={codeLineH()}
      />
    </div>
  );
}

export const toolUnitDef = defineUnit<ChatToolCall, ToolVars>({
  kind: 'tool',
  margin: { top: 2, bottom: 2 },
  vars: TOOL_VARS,

  estimate(item, ctx, vars): number {
    // O(1): no width-accurate wrap here, so count source lines rather than
    // visual ones. The virtualizer replaces this with measure() before the row
    // enters the window.
    //
    // Every section is gated on `expanded`, the failure reason included, so a
    // collapsed row estimates to its header exactly like a successful one. An
    // estimate that still counted the failure would guess every collapsed failed
    // row a section too tall, and the scrollbar would resettle as each came into
    // the window and got measured for real.
    const expanded = ctx.expanded(item.id);
    const counted: Array<[string | undefined, number]> = [
      [expanded ? toolFailureText(item) : undefined, vars.panelMaxLines],
      [expanded ? item.request : undefined, vars.panelMaxLines],
      [expanded ? toolDisclosedResult(item) : undefined, vars.panelMaxLines],
    ];
    const sourceLines = counted.reduce(
      (sum, [text, cap]) => (text ? sum + Math.min(text.split('\n').length, cap) : sum),
      0
    );
    return vars.rowH + sourceLines * ctx.theme.fonts.code.lineHeight;
  },

  measure(item, ctx, vars): number {
    return toolUnitH(item, ctx, vars);
  },

  Render: ToolUnitRender,
});
