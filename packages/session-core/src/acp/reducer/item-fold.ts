/**
 * Item-level fold: NormalizedEvent -> TranscriptItem[].
 *
 * foldItem applies one NormalizedEvent to an existing item list and returns
 * the updated list. The fold materializes streaming ACP updates into concrete
 * turn-owned models: messages, thinking segments, tool-call items, and
 * deterministic tool groups.
 *
 * finalizeItems settles all in-progress states for a turn that has just been
 * committed (thinking done + durationMs, running tool/group -> done).
 *
 * Both functions are pure and allocation-efficient: only changed items are
 * replaced; unchanged items are returned by reference.
 */

import type { EntityContent } from '../models/entity-content';
import { SESSION_PLAN_ID } from '../models/plan';
import type { TerminalExit } from '../models/terminals';
import type {
  CreatePlanToolCall,
  TranscriptCompaction,
  TranscriptContextReset,
  TranscriptSessionNotice,
  TranscriptItem,
  TranscriptMessage,
  TranscriptThinking,
  ToolCallItem,
  ToolGroup,
  ToolImage,
  ToolNode,
  ToolStatus,
} from '../models/turns';
import {
  makeCompactionId,
  makeContextResetId,
  makeSessionNoticeId,
  messageEntityId,
  makePlanId,
  makeThinkingId,
  makeToolGroupId,
  makeToolId,
} from './ids';
import type {
  NormalizedEvent,
  NormalizedToolLocation,
  NormalizedToolStatus,
} from './normalized-event';
import { foldMessageContent } from './message-fold';
import { parseMcpToolName } from '../models/turns/opened-outputs';
import { patchToolEntity } from './tool-patch';
import { projectToolContent } from '../models/tool-payload';

export type FoldEvent =
  | Exclude<NormalizedEvent, { kind: 'message' | 'thinking' }>
  | (Extract<NormalizedEvent, { kind: 'message' }> & { messageId: string })
  | (Extract<NormalizedEvent, { kind: 'thinking' }> & { messageId: string });

function mapToolStatus(status: NormalizedToolStatus | null | undefined): ToolStatus | undefined {
  switch (status) {
    case 'pending':
    case 'in_progress':
      return 'running';
    case 'completed':
      return 'done';
    case 'failed':
      return 'error';
    default:
      return undefined;
  }
}

/** 有没有真的说出一个字 —— 空串和只有空白都不算。 */
function hasText(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

function isToolCallItem(item: TranscriptItem): item is ToolCallItem {
  return item.kind.endsWith('-tool-call');
}

function isToolGroup(item: TranscriptItem): item is ToolGroup {
  return item.kind === 'tool-group';
}

function isSubagentKind(toolKind: string | null | undefined): boolean {
  return toolKind === 'subagent' || toolKind === 'task' || toolKind === 'agent';
}

function isSearchKind(toolKind: string | null | undefined): boolean {
  return toolKind === 'search' || toolKind === 'grep';
}

function isReadKind(toolKind: string | null | undefined, title?: string | null): boolean {
  return toolKind === 'read' || toolKind === 'read_file' || title?.startsWith('Read ') === true;
}

/** A declared deletion can name a file even when no renderable patch was supplied. */
function isDeleteKind(toolKind: string | null | undefined): boolean {
  return toolKind === 'delete' || toolKind === 'delete_file';
}

function isExecuteKind(toolKind: string | null | undefined): boolean {
  return toolKind === 'execute' || toolKind === 'terminal' || toolKind === 'bash';
}

function isMcpToolKind(toolKind: string | null | undefined): boolean {
  return toolKind === 'mcp-tool' || toolKind === 'mcp_tool';
}

function isWebFetchKind(toolKind: string | null | undefined): boolean {
  return toolKind === 'web-fetch' || toolKind === 'web_fetch' || toolKind === 'fetch';
}

function compareSeq(a: { seq: number }, b: { seq: number }): number {
  return a.seq - b.seq;
}

function stripChildren<T extends ToolCallItem>(item: T): T {
  if (!item.children?.length) return item;
  const { children: _children, ...withoutChildren } = item;
  return withoutChildren as T;
}

function flattenItems(items: TranscriptItem[]): TranscriptItem[] {
  const flat: TranscriptItem[] = [];
  const visit = (item: TranscriptItem | ToolNode): void => {
    if (isToolGroup(item)) {
      for (const child of item.children) visit(child);
      return;
    }
    if (isToolCallItem(item)) {
      flat.push(stripChildren(item));
      for (const child of item.children ?? []) visit(child);
      return;
    }
    flat.push(item);
  };
  for (const item of items) visit(item);
  return flat.sort(compareSeq);
}

function maxSeq(items: TranscriptItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.seq), -1);
}

function nextSeq(items: TranscriptItem[]): number {
  return maxSeq(items) + 1;
}

/** Payload fields every tool kind carries, independent of which renderer claims it. */
type ToolPayloadFields = {
  /** 供应商自己的工具名(标题是显示名时);见 BaseToolCallItem。 */
  toolName?: string;
  rawInput?: string;
  rawOutput?: string;
  outputText?: string;
  /** 工具交回来的图;见 BaseToolCallItem。 */
  images?: ToolImage[];
  /** 这次调用留下的后台任务 id(#5117);见 BaseToolCallItem。 */
  backgroundTaskId?: string;
  /** 那个后台任务的完成通知到了(#5117)。 */
  backgroundTaskDone?: true;
};

function toolPayloadFields(params: ToolPayloadFields): ToolPayloadFields {
  return {
    ...(params.toolName !== undefined ? { toolName: params.toolName } : {}),
    ...(params.rawInput !== undefined ? { rawInput: params.rawInput } : {}),
    ...(params.rawOutput !== undefined ? { rawOutput: params.rawOutput } : {}),
    ...(params.outputText !== undefined ? { outputText: params.outputText } : {}),
    ...(params.images !== undefined ? { images: params.images } : {}),
    ...(params.backgroundTaskId !== undefined ? { backgroundTaskId: params.backgroundTaskId } : {}),
    ...(params.backgroundTaskDone !== undefined
      ? { backgroundTaskDone: params.backgroundTaskDone }
      : {}),
  };
}

function baseToolFields(
  id: string,
  seq: number,
  toolCallId: string,
  title: string,
  status: NormalizedToolStatus | null,
  parentToolCallId: string | undefined,
  inputSummary?: string
): Omit<ToolCallItem, 'kind'> {
  return {
    id,
    seq,
    toolCallId,
    title,
    status: mapToolStatus(status) ?? 'running',
    ...(inputSummary !== undefined ? { inputSummary } : {}),
    ...(parentToolCallId !== undefined ? { parentToolCallId } : {}),
  };
}

export function createToolCallItem(params: {
  id: string;
  seq: number;
  toolCallId: string;
  title: string;
  toolKind: string | null;
  status: NormalizedToolStatus | null;
  parentToolCallId: string | undefined;
  inputSummary?: string;
  toolName?: string;
  rawInput?: string;
  rawOutput?: string;
  outputText?: string;
  images?: ToolImage[];
  backgroundTaskId?: string;
  backgroundTaskDone?: true;
  terminalId?: string;
  exitStatus?: TerminalExit;
  locations: ReadonlyArray<NormalizedToolLocation>;
  contentBlocks?: EntityContent[];
  /**
   * 这条调用是什么时候到的(墙钟)。目前只有子智能体那一支要它 —— 卡上那句「跑了多久」
   * 从它算起。
   *
   * ⚠️ 子智能体条目有**两条**创建路径:`upsertSpecialEvent` 那条(供应商报了 Agent/Task
   * 工具名)一直在写 `startedAt`,而这一条(按 `toolKind` 认出来的)先前不写 ⇒ 走到这儿的
   * 那些卡时长恒是 `0s`,而进度条靠步数算、看着还挺满,于是「跑了很久」和「刚起」长得一样。
   * owner 2026-09-06 截图里四张卡全是 0s,就是这一条。
   */
  startedAt?: number;
}): ToolCallItem {
  const base = {
    ...baseToolFields(
      params.id,
      params.seq,
      params.toolCallId,
      params.title,
      params.status,
      params.parentToolCallId,
      params.inputSummary
    ),
    ...toolPayloadFields(params),
    toolKind: params.toolKind,
    locations: [...params.locations],
    ...(params.contentBlocks !== undefined ? { contentBlocks: params.contentBlocks } : {}),
  };
  if (projectToolContent(params.contentBlocks ?? []).diffs.length) return { kind: 'patch-tool-call', ...base };
  const { title, toolKind } = params;
  if (isSubagentKind(toolKind)) {
    return {
      kind: 'spawn-subagent-tool-call',
      ...base,
      name: title,
      ...(params.startedAt !== undefined ? { startedAt: params.startedAt } : {}),
    };
  }
  if (isSearchKind(toolKind)) {
    return { kind: 'search-tool-call', ...base, query: title };
  }
  if (isMcpToolKind(toolKind)) {
    return { kind: 'mcp-tool-call', ...base, tool: title };
  }
  // 按名字认(见 parseMcpToolName):ACP 那侧永远给不出 mcp 这个 kind,
  // 不这么认的话每次 MCP 调用都只剩一条原始函数名。
  const mcp = parseMcpToolName(params.toolName ?? title);
  if (mcp) {
    return { kind: 'mcp-tool-call', ...base, server: mcp.server, tool: mcp.tool };
  }
  if (isWebFetchKind(toolKind)) {
    return { kind: 'web-fetch-tool-call', ...base, url: title };
  }
  if (isReadKind(toolKind, title)) {
    const path = params.locations[0]?.path;
    return {
      kind: 'read-tool-call',
      ...base,
      ...(path !== undefined ? { path } : {}),
    };
  }
  const deletedContent = declaredDeletionContent(toolKind, params.locations);
  if (deletedContent) return { kind: 'patch-tool-call', ...base, contentBlocks: deletedContent };
  if (isExecuteKind(toolKind)) {
    return {
      kind: 'execute-tool-call',
      ...base,
      command: title,
      ...(params.terminalId !== undefined ? { terminalId: params.terminalId } : {}),
      ...(params.exitStatus !== undefined ? { exitStatus: params.exitStatus } : {}),
    };
  }
  return { kind: 'unknown-tool-call', ...base, toolKind, name: title };
}

function declaredDeletionContent(
  toolKind: string | null,
  locations: ReadonlyArray<NormalizedToolLocation>,
): EntityContent[] | undefined {
  if (!isDeleteKind(toolKind)) return undefined;
  const path = locations[0]?.path;
  // ⚠️ 没有路径就**不认**:删除事实必须有文件身份,硬塞一个空串等于在行上
  // 摆一个不存在的文件名。宁可留在 unknown —— 那一行至少还说得出自己叫什么。
  if (path === undefined) return undefined;
  return [{ type: 'diff', changes: [{ operation: 'delete', path }], scope: 'unknown' }];
}

function upsertToolCallItem(items: TranscriptItem[], next: ToolCallItem): TranscriptItem[] {
  const idx = items.findIndex((item) => isToolCallItem(item) && item.id === next.id);
  if (idx >= 0) return items.map((item, i) => (i === idx ? next : item));
  return [...items, next];
}

type SubagentEvent = Extract<NormalizedEvent, { kind: 'subagent' }>;

function subagentEventPayload(event: SubagentEvent) {
  return {
    ...(event.inputSummary !== undefined ? { inputSummary: event.inputSummary } : {}),
    ...(event.background !== undefined ? { background: event.background } : {}),
    ...(event.rawInput !== undefined ? { rawInput: event.rawInput } : {}),
    ...(event.rawOutput !== undefined ? { rawOutput: event.rawOutput } : {}),
    ...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
    ...(event.subagentSessionId !== undefined ? { subagentSessionId: event.subagentSessionId } : {}),
    ...(event.canCancel !== undefined ? { canCancel: event.canCancel } : {}),
    ...(event.outputText !== undefined ? { outputText: event.outputText } : {}),
    ...(event.model !== undefined ? { model: event.model } : {}),
  };
}

function createSubagentEventItem(
  event: SubagentEvent,
  prior: ToolCallItem | undefined,
  { id, seq, at, mapped, parentToolCallId }: {
    id: string;
    seq: number;
    at: number;
    mapped: ToolStatus;
    parentToolCallId: string | undefined;
  },
): ToolCallItem | undefined {
  // ⚠️ 先摊开上一版,再让这条事件覆盖它带来的那几格。
  //
  // 这一支原来每次都**从头重建**条目,于是「字段缺席」被当成了「字段被清空」——
  // 而 ACP 的约定恰恰相反(见 normalized-event 里 locations 那条:undefined = 保持不变)。
  // 真机后果:claude 的首条 tool_call 带 `rawInput: {}`,派活的描述在随后的
  // tool_call_update 才到,而**完成**那条又不带 rawInput ⇒ 入口解码的
  // inputSummary 是 undefined,把先前那句描述抹掉。行上就只剩一句「Agent 已完成」,
  // 并行派几个就是几行一模一样的(owner 验收 2026-09-05,一屏 8 行)。
  // A native identity can arrive after the launch arguments; reclassify the same entity without dropping its payload.
  // ⚠️ 一条**说不出话**的事件不许立起一行:没名字、也没描述。已经有行了就照旧更新
  // 它;还没有行就**不要建**。
  //
  // ⚠️ `agentId` **不算凭据**——它是内部 id,claude 自己在工具结果里就写着
  // 「internal ID - do not mention to user」。拿它立一行,行上只能显示一个通用词,
  // 对读者等于什么都没说。我第一版把 agentId 也算成凭据,真机上那 13 行空行就是
  // 从这儿漏过去的(2026-09-05 实测:那一轮 claude 的会话日志里只有 4 次 Agent 调用)。
  //
  // owner 真机 2026-09-05:并行派 4 个子任务,4 行正确的下面又摞了 9 行空的
  // 「子智能体 已完成」——没有片、没有小箭头、没有名字。落定重载后消失,因为那些
  // 只在流式过程里出现的更新事件不会被重放。并行派几个就摞几行,正是最初那个
  // 「N 行一模一样」的形状换了张脸。
  //
  // ⚠️ 这**不是**「更新先于创建到达」那种情形 —— 那种带着 title,照建不误
  // (`tool-coverage-4981` 里「update 先到、名字后补」守着)。
  if (prior === undefined && !hasText(event.title) && !hasText(event.inputSummary)) {
    return undefined;
  }
  return {
    ...(prior ?? {}),
    kind: 'spawn-subagent-tool-call',
    id,
    seq,
    toolCallId: event.toolCallId,
    // ⚠️ 名字也照「缺席 = 保持不变」办,理由与下面 inputSummary 那段同源:
    // claude 的末条事件不带 title,无条件写进来就会把第二条带来的真名字盖掉。
    // 从头到尾都没有名字时留空串 —— 行映射那层会落到「子智能体」,
    // ❌ 不在这里编一个,编出来的词分不清是供应商给的还是我们造的。
    title: event.title ?? prior?.title ?? '',
    name: event.title ?? (prior && 'name' in prior ? prior.name : prior?.title) ?? '',
    // 第一次见到它才记起点;之后的更新事件不许覆盖,否则进度条会被每条更新推回原点。
    startedAt: (prior && 'startedAt' in prior ? prior.startedAt : undefined) ?? at,
    status: mapped,
    ...subagentEventPayload(event),
    ...(parentToolCallId !== undefined ? { parentToolCallId } : {}),
  };
}

function upsertSpecialEvent(
  items: TranscriptItem[],
  event: Extract<NormalizedEvent, { kind: 'subagent' | 'search' | 'mcp_tool' | 'web_fetch' }>,
  turnId: string,
  at: number
): TranscriptItem[] {
  const id = makeToolId(turnId, event.toolCallId);
  const existing = items.find(
    (item): item is ToolCallItem => isToolCallItem(item) && item.id === id
  );
  const seq = existing?.seq ?? nextSeq(items);
  const parentToolCallId = event.parentToolCallId ?? undefined;
  const mapped = mapToolStatus(event.status) ?? 'running';

  let next: ToolCallItem;
  switch (event.kind) {
    case 'subagent': {
      const subagent = createSubagentEventItem(event, existing, { id, seq, at, mapped, parentToolCallId });
      if (subagent === undefined) return items;
      next = subagent;
      break;
    }
    case 'search':
      next = {
        kind: 'search-tool-call',
        id,
        seq,
        toolCallId: event.toolCallId,
        title: event.query,
        query: event.query,
        status: mapped,
        ...(event.matchCount !== undefined ? { matchCount: event.matchCount } : {}),
        ...(parentToolCallId !== undefined ? { parentToolCallId } : {}),
      };
      break;
    case 'mcp_tool':
      next = {
        kind: 'mcp-tool-call',
        id,
        seq,
        toolCallId: event.toolCallId,
        title: event.tool,
        tool: event.tool,
        status: mapped,
        ...(event.server !== undefined ? { server: event.server } : {}),
        ...(event.inputSummary !== undefined ? { inputSummary: event.inputSummary } : {}),
        ...(parentToolCallId !== undefined ? { parentToolCallId } : {}),
      };
      break;
    case 'web_fetch':
      next = {
        kind: 'web-fetch-tool-call',
        id,
        seq,
        toolCallId: event.toolCallId,
        title: event.title ?? event.url,
        url: event.url,
        status: mapped,
        ...(event.title !== undefined ? { pageTitle: event.title } : {}),
        ...(parentToolCallId !== undefined ? { parentToolCallId } : {}),
      };
      break;
  }

  return normalizeToolStructure(upsertToolCallItem(items, next), turnId);
}

/**
 * Auto-finalize any open thinking rows when a non-thinking content event
 * arrives. Mirrors the renderer's applyFinalizeOpenThinking behavior.
 */
function finalizeOpenThinking(items: TranscriptItem[], now: number): TranscriptItem[] {
  let changed = false;
  const result = items.map((item) => {
    if (item.kind === 'thinking' && item.status === 'thinking') {
      changed = true;
      return {
        ...item,
        status: 'done' as const,
        durationMs: now - item.startedAt,
      } satisfies TranscriptThinking;
    }
    return item;
  });
  return changed ? result : items;
}

function planStatus(entries: Extract<NormalizedEvent, { kind: 'plan' }>['entries']): ToolStatus {
  return entries.some((entry) => entry.status === 'in_progress') ? 'running' : 'done';
}

function upsertPlanToolCall(
  items: TranscriptItem[],
  turnId: string,
  event: Extract<NormalizedEvent, { kind: 'plan' }>
): TranscriptItem[] {
  const planId = event.planId ?? SESSION_PLAN_ID;
  const id = planId === SESSION_PLAN_ID ? makePlanId(turnId) : `${makePlanId(turnId)}:${planId}`;
  const idx = items.findIndex((it) => it.kind === 'create-plan-tool-call' && it.id === id);
  const next: CreatePlanToolCall = {
    kind: 'create-plan-tool-call',
    id,
    seq: idx >= 0 ? items[idx].seq : nextSeq(items),
    toolCallId: id,
    title: 'Plan updated',
    status: planStatus(event.entries),
    planId,
  };
  if (idx >= 0) {
    const existing = items[idx] as CreatePlanToolCall;
    return items.map((item, i) =>
      i === idx
        ? {
            ...existing,
            status: next.status,
            title: next.title,
            planId: next.planId,
          }
        : item
    );
  }
  return [...items, next];
}

function nodeStatus(node: ToolNode): ToolStatus {
  return node.status;
}

function readGroupStatus(children: ToolNode[]): ToolStatus {
  if (children.some((child) => nodeStatus(child) === 'running')) return 'running';
  if (children.some((child) => nodeStatus(child) === 'error')) return 'error';
  return 'done';
}

function wrapReadGroups<T extends TranscriptItem | ToolNode>(items: T[]): Array<T | ToolGroup> {
  return wrapRuns(items, 'read-tool-call', 'read-batch');
}

/** 把**连续的**同类调用收成一个 group;不足两个就原样放回。 */
function wrapRuns<T extends TranscriptItem | ToolNode>(
  items: T[],
  runKind: ToolNode['kind'],
  groupKind: ToolGroup['groupKind']
): Array<T | ToolGroup> {
  const result: Array<T | ToolGroup> = [];
  for (let i = 0; i < items.length; ) {
    const item = items[i];
    if (item.kind !== runKind) {
      result.push(item);
      i += 1;
      continue;
    }

    const run: ToolNode[] = [item as unknown as ToolNode];
    let j = i + 1;
    while (j < items.length && items[j].kind === runKind) {
      run.push(items[j] as unknown as ToolNode);
      j += 1;
    }

    if (run.length > 1) {
      result.push({
        kind: 'tool-group',
        id: makeToolGroupId(run[0].id),
        seq: run[0].seq,
        label: `${run.length} file reads`,
        groupKind,
        status: readGroupStatus(run),
        children: run,
      });
    } else {
      result.push(item);
    }
    i = j;
  }
  return result;
}

function buildTree(flatItems: TranscriptItem[], turnId: string): TranscriptItem[] {
  const toolById = new Map<string, ToolCallItem>();
  const childrenByParent = new Map<string, ToolCallItem[]>();
  const topLevel: TranscriptItem[] = [];

  for (const item of flatItems) {
    if (isToolCallItem(item)) {
      toolById.set(item.id, stripChildren(item));
    }
  }

  for (const item of flatItems) {
    if (!isToolCallItem(item)) {
      topLevel.push(item);
      continue;
    }

    const parentItemId =
      item.parentToolCallId !== undefined ? makeToolId(turnId, item.parentToolCallId) : undefined;
    if (parentItemId !== undefined && toolById.has(parentItemId)) {
      const children = childrenByParent.get(parentItemId) ?? [];
      children.push(stripChildren(item));
      childrenByParent.set(parentItemId, children);
    } else {
      topLevel.push(stripChildren(item));
    }
  }

  const attachChildren = (item: ToolCallItem): ToolCallItem => {
    const rawChildren = childrenByParent.get(item.id);
    if (!rawChildren?.length) return stripChildren(item);

    const children = wrapReadGroups(rawChildren.map(attachChildren).sort(compareSeq)) as ToolNode[];
    return { ...stripChildren(item), children };
  };

  const attached = topLevel.map(
    (item): TranscriptItem => (isToolCallItem(item) ? attachChildren(item) : item)
  );

  return wrapReadGroups(attached.sort(compareSeq)) as TranscriptItem[];
}

function normalizeToolStructure(items: TranscriptItem[], turnId: string): TranscriptItem[] {
  return buildTree(flattenItems(items), turnId);
}

/**
 * Apply one NormalizedEvent to a turn's item list, returning an updated list.
 * The turnId is used for id synthesis — all item ids are scoped to the turn.
 *
 * Content-bearing events (message, tool, diff, plan) auto-finalize any open
 * thinking rows before appending (the agent has moved past the reasoning phase).
 */
function foldToolEntity(
  items: TranscriptItem[],
  event: Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>,
  turnId: string,
  at: number,
): TranscriptItem[] {
  const toolId = makeToolId(turnId, event.toolCallId);
  const owned = items.filter((item): item is ToolCallItem => isToolCallItem(item) && item.toolCallId === event.toolCallId);
  const previous = owned.find(item => item.id === toolId) ?? owned[0];
  const { next, patch } = nextToolEntity(previous, event, toolId, previous ? previous.seq : nextSeq(items), at);
  return patch ? upsertToolCallItem(items, next) : placeToolEntity(items, event, next);
}

/** The entity a tool event leaves: `previous` (without children) patched, or a new one at `seq`; `patch` when it now holds a diff. */
function nextToolEntity(
  previous: ToolCallItem | undefined,
  event: Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>,
  toolId: string,
  seq: number,
  at: number,
): { next: ToolCallItem; patch: boolean } {
  const initial = previous ?? createToolCallItem({
    id: toolId, seq, toolCallId: event.toolCallId,
    title: '', toolKind: null, status: null, parentToolCallId: undefined, locations: [], startedAt: at,
  });
  const merged = patchToolEntity(initial, event);
  // A provider-owned specialized event already classified this entity; a sparse patch keeps that classification.
  const fresh = previous && event.toolKind === undefined && (merged.toolKind === undefined || previous.kind === 'spawn-subagent-tool-call') ? merged : createToolCallItem({
    ...merged, id: toolId, seq: initial.seq, toolKind: merged.toolKind ?? null,
    status: event.status ?? null, locations: merged.locations ?? [],
    parentToolCallId: merged.parentToolCallId,
  });
  const next = { ...(fresh.kind === merged.kind ? merged : {}), ...fresh, status: merged.status } as ToolCallItem;
  if (merged.contentBlocks !== undefined) next.contentBlocks = merged.contentBlocks;
  if (projectToolContent(next.contentBlocks ?? []).diffs.length) return { next: { ...next, kind: 'patch-tool-call' }, patch: true };
  if (merged._meta !== undefined) next._meta = merged._meta;
  return { next, patch: false };
}

function placeToolEntity(
  items: TranscriptItem[],
  event: Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>,
  next: ToolCallItem,
): TranscriptItem[] {
  const first = items.findIndex(item => isToolCallItem(item) && item.toolCallId === event.toolCallId);
  if (first < 0) return [...items, next];
  return items.flatMap((item, i) => isToolCallItem(item) && item.toolCallId === event.toolCallId ? i === first ? [next] : [] : [item]);
}

export function foldItem(items: TranscriptItem[], event: FoldEvent, turnId: string, at: number, stampAt?: number): TranscriptItem[] {
  const stamp = toolStampAt(event, stampAt);
  // 流式片段(消息 / 思维)只改写**一个顶层条目**的内容,改不动任何工具结构:那棵树是从 id / kind / seq
  // 派生的,而这三样一个片段都动不了。所以这条路上不必先把整份条目摊平、排序、再重建树 —— 那是
  // O(全部条目) 的活,而它恰好是全应用最热的一条路(一个回合里每来一个片段就走一次)。
  // 实测(Windows,2000 条目的回合,3000 个片段):重建树每个片段 0.90ms、合计 2.71s;只改那一条之后
  // 0.05ms、合计 0.16s(#1181)。新条目与工具事件见 `foldInPlace`。
  return updateStreamedItem(items, event, turnId, at) ?? foldInPlace(items, event, turnId, at, stampAt, stamp)
    ?? rebuildFoldItem(items, event, turnId, at, stampAt);
}

/** `foldItem` by rebuilding the whole tree for every event; `foldItem` must always leave what this leaves. */
export function rebuildFoldItem(items: TranscriptItem[], event: FoldEvent, turnId: string, at: number, stampAt?: number): TranscriptItem[] {
  const stamp = toolStampAt(event, stampAt);
  const result = updateStreamedItem(items, event, turnId, at) ?? foldIntoTree(items, event, turnId, at, stampAt);
  if (stamp === undefined) return result;
  const before = new Map(flattenItems(items).map(item => [item.id, item]));
  const clock = (item: TranscriptItem): TranscriptItem => {
    if (item.kind === 'tool-group') {
      const children = item.children.map(child => clock(child) as ToolNode);
      return children.some((child, i) => child !== item.children[i]) ? { ...item, children } : item;
    }
    if (!isToolCallItem(item)) return item;
    return stampTool(item, before.get(item.id), stamp);
  };
  return result.map(clock);
}

/** The wall clock a tool event stamps on the tools it leaves: only these kinds, and never during replay. */
function toolStampAt(event: FoldEvent, stampAt: number | undefined): number | undefined {
  return ['tool_call', 'tool_update', 'subagent_done', 'background_command_done'].includes(event.kind) ? stampAt : undefined;
}

/** A tool's arrival and completion times, stamped the first time it is seen and the first time it stops running. */
function stampTool(item: ToolCallItem, previous: TranscriptItem | undefined, stampAt: number): ToolCallItem {
  const arrival = item.at === undefined && !previous;
  const completion = item.completedAt === undefined && item.status !== 'running'
    && (!previous || ('status' in previous && previous.status === 'running'));
  return arrival || completion ? { ...item, ...(arrival ? { at: stampAt } : {}), ...(completion ? { completedAt: stampAt } : {}) } : item;
}

/**
 * @@@in-place-fold - most events of a long turn change one node of its tree: a new message or thinking row, a new
 * top-level tool call, or an update to a tool already there. Rebuilding the whole tree for each (flatten, sort,
 * `buildTree`) made a long turn quadratic: a turn of 4,000 tool calls spent about 30 s here. These shapes are applied to
 * the tree directly and leave the same tree, key for key, that the rebuild leaves. Anything that can move a node — a
 * new parent, a child arriving before its parent, a read joining a run, a kind change, two entities sharing a call
 * id — returns null and is rebuilt. `items` is always a tree this fold produced, so it is already normalized.
 */
function foldInPlace(
  items: TranscriptItem[],
  event: FoldEvent,
  turnId: string,
  at: number,
  stampAt: number | undefined,
  toolStamp: number | undefined,
): TranscriptItem[] | null {
  if (event.kind === 'message' || event.kind === 'thinking') return appendRowInPlace(items, event, turnId, at, stampAt);
  if (event.kind === 'tool_call' || event.kind === 'tool_update') return foldToolInPlace(items, event, turnId, at, toolStamp);
  return null;
}

/** An existing row was a streamed fragment (`updateStreamedItem`); a new one always lands last, at the top level. */
function appendRowInPlace(
  items: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'message' | 'thinking' }>,
  turnId: string,
  at: number,
  stampAt: number | undefined,
): TranscriptItem[] | null {
  const scan = treeScan(items, null);
  if (scan.rebuild) return null;
  const row = event.kind === 'message'
    ? newMessage(event, turnId, scan.maxSeq + 1, stampAt)
    : newThinking(event, turnId, scan.maxSeq + 1, at);
  return [...finalizeOpenThinking(items, at), row];
}

function foldToolInPlace(
  items: TranscriptItem[],
  event: Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>,
  turnId: string,
  at: number,
  toolStamp: number | undefined,
): TranscriptItem[] | null {
  const scan = treeScan(items, event.toolCallId);
  const toolId = makeToolId(turnId, event.toolCallId);
  if (scan.rebuild || scan.hits.length > 1 || (scan.hits.length === 1 && scan.hits[0].node.id !== toolId)) return null;
  const hit = scan.hits[0];
  const previous = hit ? stripChildren(hit.node) : undefined;
  const { next } = nextToolEntity(previous, event, toolId, previous ? previous.seq : scan.maxSeq + 1, at);
  const top = finalizeOpenThinking(items, at);
  if (!hit) {
    if (scan.orphan || next.parentToolCallId !== undefined || next.kind === 'read-tool-call') return null;
    return [...top, toolStamp === undefined ? next : stampTool(next, undefined, toolStamp)];
  }
  return updateToolInPlace(items, top, hit, next, toolStamp);
}

/** The tool at `hit` replaced by `next`, when it keeps its kind and parent, so nothing around it moves. */
function updateToolInPlace(
  items: TranscriptItem[],
  top: TranscriptItem[],
  hit: TreeScan['hits'][number],
  next: ToolCallItem,
  toolStamp: number | undefined,
): TranscriptItem[] | null {
  if (next.kind !== hit.node.kind || next.parentToolCallId !== hit.node.parentToolCallId) return null;
  const attached = hit.node.children?.length ? { ...next, children: hit.node.children } as ToolCallItem : next;
  // The clock reaches the top level and read groups there, never a tool's own children (`rebuildFoldItem`).
  const clocked = hit.path.length === 1 || (hit.path.length === 2 && isToolGroup(items[hit.path[0]]));
  const node = toolStamp === undefined || !clocked ? attached : stampTool(attached, stripChildren(hit.node), toolStamp);
  return replaceAt(top === items ? [...items] : top, hit.path, node);
}

type TreeScan = { maxSeq: number; hits: Array<{ node: ToolCallItem; path: number[] }>; orphan: boolean; rebuild: boolean };

/**
 * One walk of the tree: the highest seq, the tool nodes of `toolCallId`, whether any node names it as its parent, and
 * whether a rebuild would rewrite a node it does not touch. The rebuild writes every parent as `{ ...tool, children }`
 * and recomputes every read group's status; a tool stamped after its children were attached carries its stamp after
 * them, and a committed turn patched in place (`patchToolCallInTurns`) can hold a group whose status lags its children.
 * The display bytes follow both, so such a tree is rebuilt.
 */
function treeScan(items: readonly (TranscriptItem | ToolNode)[], toolCallId: string | null): TreeScan {
  const scan: TreeScan = { maxSeq: -1, hits: [], orphan: false, rebuild: false };
  const path: number[] = [];
  const visit = (nodes: readonly (TranscriptItem | ToolNode)[]): void => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      path.push(i);
      if (isToolGroup(node as TranscriptItem)) {
        const group = node as ToolGroup;
        if (group.status !== readGroupStatus(group.children)) scan.rebuild = true;
        visit(group.children);
      } else {
        if (node.seq > scan.maxSeq) scan.maxSeq = node.seq;
        if (isToolCallItem(node as TranscriptItem)) {
          const tool = node as ToolCallItem;
          if (tool.toolCallId === toolCallId) scan.hits.push({ node: tool, path: [...path] });
          if (toolCallId !== null && tool.parentToolCallId === toolCallId) scan.orphan = true;
          if (tool.children?.length) {
            if (Object.keys(tool).at(-1) !== 'children') scan.rebuild = true;
            visit(tool.children);
          }
        }
      }
      path.pop();
    }
  };
  visit(items);
  return scan;
}

/** `top` with the node at `path` replaced; the groups and tools above it are copied, a read group's status recomputed. */
function replaceAt(top: TranscriptItem[], path: readonly number[], node: ToolCallItem): TranscriptItem[] {
  const place = (nodes: (TranscriptItem | ToolNode)[], depth: number): void => {
    const at = path[depth];
    if (depth === path.length - 1) { nodes[at] = node; return; }
    const parent = nodes[at] as ToolGroup | ToolCallItem;
    const children = [...parent.children!] as ToolNode[];
    place(children, depth + 1);
    nodes[at] = isToolGroup(parent as TranscriptItem)
      ? { ...(parent as ToolGroup), status: readGroupStatus(children), children }
      : { ...(parent as ToolCallItem), children } as ToolCallItem;
  };
  place(top, 0);
  return top;
}

function foldIntoTree(
  items: TranscriptItem[],
  event: FoldEvent,
  turnId: string,
  at: number,
  stampAt: number | undefined
): TranscriptItem[] {
  const flatItems = flattenItems(items);
  switch (event.kind) {
    case 'message':
      return foldNewMessage(flatItems, event, turnId, at, stampAt);

    case 'thinking': {
      // 同上:已经在场的思维行由 `updateStreamedItem` 接走,这里只剩新建。
      return normalizeToolStructure([...finalizeOpenThinking(flatItems, at), newThinking(event, turnId, nextSeq(flatItems), at)], turnId);
    }

    /**
     * 上下文压缩的那一条痕迹（spec `session-history-replay`）。同一次压缩的续报按
     * `compactionId` 落回同一行:`in_progress` 立行,`completed`/`failed` 就地改状态,
     * 摘要分块往上接。❌ 不新开行 —— 一次压缩在界面上只能是一条线。
     */
    case 'compaction':
      return foldCompaction(flatItems, event, turnId, at);

    case 'compaction_summary_chunk':
      return foldCompactionSummaryChunk(items, flatItems, event, turnId);

    /**
     * 引擎接不上、已替这条会话开了一条新的。一条会话的一次重开只画一条线 ——
     * 重复推送落回同一行,❌ 不叠成两条。
     */
    case 'context_reset':
      return foldContextReset(flatItems, event, turnId, at, stampAt);

    /**
     * 这条会话的运行条件出了事（模型没了 / 模型被换了），但会话照常开
     * （spec `session-always-openable`）。同一件事只画一行，重复推送落回同一行 ——
     * 与 `context_reset` 同一个约定，❌ 不叠成两条。
     */
    case 'session_notice':
      return foldSessionNotice(flatItems, event, turnId, at, stampAt);

    case 'tool_call':
    case 'tool_update': {
      const base = finalizeOpenThinking(flatItems, at);
      return normalizeToolStructure(foldToolEntity(base, event, turnId, at), turnId);
    }

    case 'subagent':
    case 'search':
    case 'mcp_tool':
    case 'web_fetch': {
      const base = finalizeOpenThinking(flatItems, at);
      return upsertSpecialEvent(base, event, turnId, at);
    }

    case 'subagent_done':
      return foldSubagentDone(flatItems, event, turnId, at);

    case 'background_command_done':
      return foldBackgroundCommandDone(flatItems, event, turnId, at);

    case 'plan': {
      const base = finalizeOpenThinking(flatItems, at);
      return normalizeToolStructure(upsertPlanToolCall(base, turnId, event), turnId);
    }

    // session-config / meta variants never reach foldItem (router intercepts them),
    // but the extended NormalizedEvent union requires a total switch.
    case 'agent_state':
    case 'transcript_path':
    case 'ignored':
    // falls through
    default:
      return items;
  }
}

function foldNewMessage(
  flatItems: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'message' }>,
  turnId: string,
  at: number,
  stampAt: number | undefined
): TranscriptItem[] {
  // 已经在这个回合里的消息由 `updateStreamedItem` 接走了(那条路不重建树),走到这里的一律是新消息。
  const base = finalizeOpenThinking(flatItems, at);
  return normalizeToolStructure([...base, newMessage(event, turnId, nextSeq(base), stampAt)], turnId);
}

function newMessage(
  event: Extract<FoldEvent, { kind: 'message' }>,
  turnId: string,
  seq: number,
  stampAt: number | undefined
): TranscriptMessage {
  return foldMessageContent({
    kind: 'message',
    id: messageEntityId(turnId, event),
    seq,
    role: event.role,
    text: '',
    ...(event.attachments?.length ? { attachments: event.attachments } : {}),
    ...(event.annotations?.length ? { annotations: event.annotations } : {}),
    ...(event.revertAnchor ? { revertAnchor: event.revertAnchor } : {}),
    ...(event.revertFiles ? { revertFiles: true as const } : {}),
    // 只在**新建**这条消息时写:它说的是这条消息什么时候开始到的,后面的分片不该把它往后推。
    ...(stampAt !== undefined ? { at: stampAt } : {}),
  }, event);
}

function newThinking(event: Extract<FoldEvent, { kind: 'thinking' }>, turnId: string, seq: number, at: number): TranscriptThinking {
  return foldMessageContent({
    kind: 'thinking',
    id: makeThinkingId(turnId, event.messageId),
    seq,
    segmentId: event.messageId,
    text: '',
    status: 'thinking',
    startedAt: at,
  }, event);
}

function foldCompaction(
  flatItems: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'compaction' }>,
  turnId: string,
  at: number
): TranscriptItem[] {
  const id = makeCompactionId(turnId, event.compactionId);
  const base = finalizeOpenThinking(flatItems, at);
  const idx = base.findIndex((it) => it.kind === 'compaction' && it.id === id);
  if (idx >= 0) {
    const row = base[idx] as TranscriptCompaction;
    const updated: TranscriptCompaction = {
      ...row,
      // 没带状态的是补数更新(token 数),❌ 不许拿它把 completed 改回 in_progress。
      ...(event.status !== undefined ? { status: event.status } : {}),
      // 终报带的摘要是**权威版**(RFD: "authoritative final replacement"),覆盖流式拼的那份;
      // 不带就保留已经拼好的,❌ 别把它清空。
      ...(event.summary !== undefined ? { summary: event.summary } : {}),
      // 开场那条只报「在压」,token 数要等终报才有 ⇒ 一律「有才盖」,
      // ❌ 别无条件展开 event,那会把开场已经记下的字段抹成 undefined。
      ...(event.trigger !== undefined ? { trigger: event.trigger } : {}),
      ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}),
      ...(event.postTokens !== undefined ? { postTokens: event.postTokens } : {}),
      ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      ...(event.error !== undefined ? { error: event.error } : {}),
    };
    return normalizeToolStructure(
      base.map((it, i) => (i === idx ? updated : it)),
      turnId
    );
  }
  const row: TranscriptCompaction = {
    kind: 'compaction',
    id,
    seq: nextSeq(base),
    compactionId: event.compactionId,
    status: event.status ?? 'in_progress',
    summary: event.summary ?? '',
    startedAt: at,
    ...(event.trigger !== undefined ? { trigger: event.trigger } : {}),
    ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}),
    ...(event.postTokens !== undefined ? { postTokens: event.postTokens } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(event.error !== undefined ? { error: event.error } : {}),
  };
  return normalizeToolStructure([...base, row], turnId);
}

function foldCompactionSummaryChunk(
  items: TranscriptItem[],
  flatItems: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'compaction_summary_chunk' }>,
  turnId: string
): TranscriptItem[] {
  const id = makeCompactionId(turnId, event.compactionId);
  const idx = flatItems.findIndex((it) => it.kind === 'compaction' && it.id === id);
  // 摘要先于边界到达是不该发生的顺序;真发生了就丢弃这一块,
  // ❌ 别凭一块摘要凭空立一条「压缩过」——那会在没压缩的会话上画出一条线。
  if (idx < 0) return items;
  const row = flatItems[idx] as TranscriptCompaction;
  return normalizeToolStructure(
    flatItems.map((it, i) => (i === idx ? { ...row, summary: row.summary + event.text } : it)),
    turnId
  );
}

function foldContextReset(
  flatItems: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'context_reset' }>,
  turnId: string,
  at: number,
  stampAt: number | undefined
): TranscriptItem[] {
  const id = makeContextResetId(turnId);
  const base = finalizeOpenThinking(flatItems, at);
  if (base.some((it) => it.kind === 'context-reset' && it.id === id)) {
    return normalizeToolStructure(base, turnId);
  }
  const row: TranscriptContextReset = {
    kind: 'context-reset',
    id,
    seq: nextSeq(base),
    reason: event.reason,
    at: stampAt ?? at,
  };
  return normalizeToolStructure([...base, row], turnId);
}

function foldSessionNotice(
  flatItems: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'session_notice' }>,
  turnId: string,
  at: number,
  stampAt: number | undefined
): TranscriptItem[] {
  const base = finalizeOpenThinking(flatItems, at);
  // 供应商提示每来一次是一件事(停了两条命令就是两行)⇒ id 带序号,❌ 按 code 并成一行。
  const id = event.code === 'provider-notice'
    ? `${makeSessionNoticeId(turnId, event.code)}:${nextSeq(base)}`
    : makeSessionNoticeId(turnId, event.code);
  if (base.some((it) => it.kind === 'session-notice' && it.id === id)) {
    return normalizeToolStructure(base, turnId);
  }
  const row: TranscriptSessionNotice = {
    kind: 'session-notice',
    id,
    seq: nextSeq(base),
    code: event.code,
    detail: event.detail,
    ...(event.effectiveValue !== undefined ? { effectiveValue: event.effectiveValue } : {}),
    ...(event.title !== undefined ? { title: event.title } : {}),
    ...(stampAt !== undefined ? { at: stampAt } : {}),
  };
  return normalizeToolStructure([...base, row], turnId);
}

function foldSubagentDone(
  flatItems: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'subagent_done' }>,
  turnId: string,
  at: number
): TranscriptItem[] {
  // owner 2026-09-06:「子智能体运行完你就当 toolcall 渲染就行了」——
  // 派发一行、跑完另一行,两行都是工具调用。
  //
  // ⚠️ 这一行的 `toolCallId` 是**通知自己的**(`task-notification:<派发 id>`),
  // ❌ 不复用派发那次调用的 id:复用了 fold 会把它认成同一次调用的更新,
  // 「跑完了」又变回对派发行的一次状态改写 —— 那正是 owner 否掉的模型。
  const base = finalizeOpenThinking(flatItems, at);
  const toolCallId = `task-notification:${event.toolCallId}`;
  const id = makeToolId(turnId, toolCallId);
  const existing = base.find(
    (item): item is ToolCallItem => isToolCallItem(item) && item.id === id
  );
  const next: ToolCallItem = {
    ...(existing?.kind === 'subagent-done-tool-call' ? existing : {}),
    kind: 'subagent-done-tool-call',
    id,
    seq: existing?.seq ?? nextSeq(base),
    toolCallId,
    launchToolCallId: event.toolCallId,
    agentId: event.agentId,
    // 名字由 reducer 从登记册查好塞进来;查不到就空串,行上落到通用词,❌ 不编。
    title: event.name ?? '',
    name: event.name ?? '',
    // 通知到了,这次「调用」就完成了 —— 跑成/跑砸是它带回来的内容,写在 outcome 里。
    // ❌ 不写成 status:'error':通用工具行会为它打 ❌,而行名已经说了「子智能体失败」
    // (owner 2026-09-06)。
    // 说「还在跑」的通知(供应商允许同一 task 通知多次)这一行也还在跑 —— 面板那张卡
    // 靠它判要不要撤(见 subagent-roster `collectNotified`)。
    status:
      event.status === 'completed' || event.status === 'failed' || event.status === 'stopped'
        ? 'done'
        : 'running',
    outcome:
      event.status === 'failed' ? 'failed' : event.status === 'stopped' ? 'stopped' : 'completed',
    ...(event.summary !== undefined ? { summary: event.summary } : {}),
    // 它回给主智能体的正文(#5117):这一行是「它跑完了」这次调用,正文就是这次调用的
    // 结果 —— 通用工具行展开后按 `outputText` 显示,与别的工具调用同一形态。
    ...(event.outputText !== undefined ? { outputText: event.outputText } : {}),
    ...(event.outputFile !== undefined ? { outputFile: event.outputFile } : {}),
  };
  return normalizeToolStructure(upsertToolCallItem(base, next), turnId);
}

function foldBackgroundCommandDone(
  flatItems: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'background_command_done' }>,
  turnId: string,
  at: number
): TranscriptItem[] {
  // 「后台命令跑完了」与「子智能体跑完了」同一形态:自己一行,❌ 不复用命令卡的 id
  // (复用了就变回对命令卡的一次状态改写)。同一条命令的终态可能来两次(`stopped` 暂定后被
  // `completed` 纠正),按 id 合并,后到的赢。
  const base = finalizeOpenThinking(flatItems, at);
  const toolCallId = `command-done:${event.toolCallId}`;
  const id = makeToolId(turnId, toolCallId);
  const existing = base.find(
    (item): item is ToolCallItem => isToolCallItem(item) && item.id === id
  );
  const next: ToolCallItem = {
    ...(existing?.kind === 'background-command-done-tool-call' ? existing : {}),
    kind: 'background-command-done-tool-call',
    id,
    seq: existing?.seq ?? nextSeq(base),
    toolCallId,
    launchToolCallId: event.toolCallId,
    title: event.name,
    name: event.name,
    // 通知到了,这次「调用」就完成了;跑成/跑砸写在 outcome 里(与 subagent-done 同一约定)。
    status: 'done',
    outcome: event.outcome,
    ...(event.summary !== undefined ? { summary: event.summary } : {}),
  } as ToolCallItem;
  return normalizeToolStructure(upsertToolCallItem(base, next), turnId);
}

/**
 * 就地改写一个**已经在场的**顶层消息 / 思维条目;没有它(或它不在顶层)返回 null,由调用方走那条
 * 「摊平 + 重建树」的老路。
 *
 * 为什么「顶层」够用:`buildTree` 只把工具调用收进 `children`(子调用)与读组(`wrapReadGroups`),
 * 消息与思维条目永远挂在回合的第一层 —— 所以按顶层线性找一个 id,与按摊平后的整份列表找一个 id
 * 是同一件事(见 `flattenItems`)。
 *
 * 返回的一定是新数组:调用方(与整条转录的读侧)靠「换了引用」认定这一回合变了。
 */
function updateStreamedItem(
  items: TranscriptItem[],
  event: FoldEvent,
  turnId: string,
  at: number
): TranscriptItem[] | null {
  if (event.kind === 'message') {
    return updateStreamedMessage(items, event, turnId, at);
  }

  if (event.kind === 'thinking') {
    const id = makeThinkingId(turnId, event.messageId);
    const idx = items.findIndex((item) => item.kind === 'thinking' && item.id === id);
    if (idx < 0) return null;
    return items.map((item, i) => (i === idx ? foldMessageContent(item as TranscriptThinking, event) : item));
  }

  return null;
}

function updateStreamedMessage(
  items: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'message' }>,
  turnId: string,
  at: number
): TranscriptItem[] | null {
  const id = messageEntityId(turnId, event);
  const idx = items.findIndex((item) => item.kind === 'message' && item.id === id);
  if (idx < 0) return null;
  return items.map((item, i) => {
    if (i === idx) {
      const message = item as TranscriptMessage;
      return foldMessageContent({
        ...message,
        ...(event.revertAnchor ? { revertAnchor: event.revertAnchor } : {}),
        ...(event.revertFiles ? { revertFiles: true as const } : {}),
        ...(event.annotations ? { annotations: event.annotations } : {}),
        ...(event.attachments && (event.attachments.length || event.attachmentsMode === 'replace')
          ? { attachments: event.attachmentsMode === 'replace' ? event.attachments : [...(message.attachments ?? []), ...event.attachments] }
          : {}),
      }, event);
    }
    // 内容型事件到达 = 代理已经离开推理阶段:顺手把还开着的思维行落定 —— 与老路里那次
    // `finalizeOpenThinking(flatItems, at)` 是同一件事(思维条目同样只在顶层)。
    return item.kind === 'thinking' && item.status === 'thinking'
      ? { ...item, status: 'done' as const, durationMs: at - item.startedAt }
      : item;
  });
}

/**
 * Settle in-progress states owned by a committed turn.
 *
 * - thinking status 'thinking' → 'done' + computed durationMs
 * - tool status 'running' → 'done', without crossing a subagent boundary
 *
 * Input must be plain objects (not Solid/MobX proxies).
 */
export function finalizeItems(items: TranscriptItem[], at: number): TranscriptItem[] {
  return items.map((item): TranscriptItem => {
    switch (item.kind) {
      case 'message':
        return item;
      case 'thinking':
        return item.status === 'thinking'
          ? { ...item, status: 'done' as const, durationMs: at - item.startedAt }
          : item;
      // 压缩行没有「跑着/跑完」这一层要收口的东西 —— 它的状态由 agent 的续报决定,
      // ❌ 不许在收尾时替它把 `in_progress` 改成 completed:那会把一次**失败**的压缩
      // 谎报成成功,而失败恰恰是用户最需要知道的那种(上下文没压掉,下一轮可能撞窗口)。
      case 'compaction':
        return item;
      // 同理:界线行没有要收口的状态。
      case 'context-reset':
        return item;
      // 会话通知行同理 —— 它说的是这条会话的运行条件,与哪一轮跑成跑砸无关。
      case 'session-notice':
        return item;
      case 'execute-tool-call':
      case 'read-tool-call':
      case 'patch-tool-call':
      case 'search-tool-call':
      case 'mcp-tool-call':
      case 'web-fetch-tool-call':
      case 'spawn-subagent-tool-call':
      case 'subagent-done-tool-call':
      case 'background-command-done-tool-call':
      case 'create-plan-tool-call':
      case 'unknown-tool-call':
      case 'tool-group':
        return finalizeNode(item) as TranscriptItem;
    }
  });
}

function finalizeNode(item: ToolNode): ToolNode {
  if (isToolGroup(item)) {
    const children = item.children.map(finalizeNode);
    return { ...item, children, status: readGroupStatus(children) };
  }

  // The launch belongs to this turn; its nested tools belong to the child.
  // Their own tool updates can still arrive after this turn is committed.
  const children = item.kind === 'spawn-subagent-tool-call'
    ? item.children
    : item.children?.map(finalizeNode);
  const status = item.status === 'running' ? 'done' : item.status;
  return {
    ...item,
    status,
    ...(children?.length ? { children } : {}),
  } as ToolNode;
}
