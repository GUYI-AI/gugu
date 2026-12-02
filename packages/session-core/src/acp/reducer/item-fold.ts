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

function nextSeq(items: TranscriptItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.seq), -1) + 1;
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
  /** Keep the first arrival time on both the native and toolKind launch paths. */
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
    const path = params.locations.at(0)?.path;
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
  const path = locations.at(0)?.path;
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
  // Sparse updates keep the launch payload. Internal agent IDs alone cannot create a visible row.
  if (prior === undefined && !hasText(event.title) && !hasText(event.inputSummary)) {
    return undefined;
  }
  return {
    ...(prior ?? {}),
    kind: 'spawn-subagent-tool-call',
    id,
    seq,
    toolCallId: event.toolCallId,
    title: event.title ?? prior?.title ?? '',
    name: event.title ?? (prior && 'name' in prior ? prior.name : prior?.title) ?? '',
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
  let result = items;
  for (const [i, item] of items.entries()) {
    if (item.kind === 'thinking' && item.status === 'thinking') {
      if (result === items) result = items.slice();
      result[i] = { ...item, status: 'done', durationMs: now - item.startedAt };
    }
  }
  return result;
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

function readGroupStatus(children: ToolNode[]): ToolStatus {
  if (children.some((child) => child.status === 'running')) return 'running';
  return children.some((child) => child.status === 'error') ? 'error' : 'done';
}

/** Group adjacent reads; a lone read keeps its original row. */
function wrapReadGroups(items: ToolCallItem[]): ToolNode[];
function wrapReadGroups(items: TranscriptItem[]): TranscriptItem[];
function wrapReadGroups(items: TranscriptItem[]): TranscriptItem[] {
  const result: TranscriptItem[] = [];
  for (let i = 0; i < items.length; ) {
    const first = items[i++];
    if (first.kind !== 'read-tool-call') {
      result.push(first);
      continue;
    }
    const reads = [first];
    while (i < items.length) {
      const next = items[i];
      if (next.kind !== 'read-tool-call') break;
      reads.push(next);
      i++;
    }
    result.push(reads.length === 1 ? first : {
      kind: 'tool-group',
      id: makeToolGroupId(first.id),
      seq: first.seq,
      label: `${reads.length} file reads`,
      groupKind: 'read-batch',
      status: readGroupStatus(reads),
      children: reads,
    });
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

    const children = wrapReadGroups(rawChildren.map(attachChildren).sort(compareSeq));
    return { ...stripChildren(item), children };
  };

  const attached = topLevel.map(
    (item): TranscriptItem => (isToolCallItem(item) ? attachChildren(item) : item)
  );

  return wrapReadGroups(attached.sort(compareSeq));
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
  const previous = owned.find(item => item.id === toolId) ?? owned.at(0);
  const initial = previous ?? createToolCallItem({
    id: toolId, seq: nextSeq(items), toolCallId: event.toolCallId,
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
  if (projectToolContent(next.contentBlocks ?? []).diffs.length) {
    return upsertToolCallItem(items, { ...next, kind: 'patch-tool-call' });
  }
  if (merged._meta !== undefined) next._meta = merged._meta;
  return placeToolEntity(items, event, next);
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
  // Existing streamed rows stay at the top level. Updating one avoids sorting and rebuilding the tool tree.
  // stampAt is the recorded wall clock, which may be absent in replay even when at is available for durations.
  const result = updateStreamedItem(items, event, turnId, at) ?? foldIntoTree(items, event, turnId, at, stampAt);
  if (stampAt === undefined || !['tool_call', 'tool_update', 'subagent_done', 'background_command_done'].includes(event.kind)) return result;
  const before = new Map(flattenItems(items).map(item => [item.id, item]));
  const clock = (item: TranscriptItem): TranscriptItem => {
    if (item.kind === 'tool-group') {
      const children = item.children.map(child => clock(child) as ToolNode);
      return children.some((child, i) => child !== item.children[i]) ? { ...item, children } : item;
    }
    if (!isToolCallItem(item)) return item;
    const previous = before.get(item.id);
    const arrival = item.at === undefined && !previous;
    const completion = item.completedAt === undefined && item.status !== 'running'
      && (!previous || ('status' in previous && previous.status === 'running'));
    return arrival || completion ? { ...item, ...(arrival ? { at: stampAt } : {}), ...(completion ? { completedAt: stampAt } : {}) } : item;
  };
  return result.map(clock);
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
      const id = makeThinkingId(turnId, event.messageId);
      // 同上:已经在场的思维行由 `updateStreamedItem` 接走,这里只剩新建。
      const newThinking: TranscriptThinking = foldMessageContent({
        kind: 'thinking',
        id,
        seq: nextSeq(flatItems),
        segmentId: event.messageId,
        text: '',
        status: 'thinking',
        startedAt: at,
      }, event);
      return normalizeToolStructure([...finalizeOpenThinking(flatItems, at), newThinking], turnId);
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

    case 'context_reset':
    case 'session_notice':
      return foldNotice(flatItems, event, turnId, at, stampAt);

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
    case 'background_command_done':
      return foldCompletion(flatItems, event, turnId, at);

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
  const id = messageEntityId(turnId, event);
  const base = finalizeOpenThinking(flatItems, at);
  const newMsg: TranscriptMessage = foldMessageContent({
    kind: 'message',
    id,
    seq: nextSeq(base),
    role: event.role,
    text: '',
    ...(event.attachments?.length ? { attachments: event.attachments } : {}),
    ...(event.files?.length ? { files: event.files } : {}),
    ...(event.annotations?.length ? { annotations: event.annotations } : {}),
    ...(event.revertAnchor ? { revertAnchor: event.revertAnchor } : {}),
    ...(event.revertFiles ? { revertFiles: true as const } : {}),
    // 只在**新建**这条消息时写:它说的是这条消息什么时候开始到的,后面的分片不该把它往后推。
    ...(stampAt !== undefined ? { at: stampAt } : {}),
  }, event);
  return normalizeToolStructure([...base, newMsg], turnId);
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
  // A final summary replaces streamed chunks. Missing fields preserve the previous values.
  const details = {
    ...(event.trigger !== undefined ? { trigger: event.trigger } : {}),
    ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}),
    ...(event.postTokens !== undefined ? { postTokens: event.postTokens } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(event.error !== undefined ? { error: event.error } : {}),
  };
  if (idx >= 0) {
    const row = base[idx] as TranscriptCompaction;
    const updated: TranscriptCompaction = {
      ...row,
      ...(event.status !== undefined ? { status: event.status } : {}),
      ...(event.summary !== undefined ? { summary: event.summary } : {}),
      ...details,
    };
    return normalizeToolStructure(base.map((item, i) => i === idx ? updated : item), turnId);
  }
  const row: TranscriptCompaction = {
    kind: 'compaction',
    id,
    seq: nextSeq(base),
    compactionId: event.compactionId,
    status: event.status ?? 'in_progress',
    summary: event.summary ?? '',
    startedAt: at,
    ...details,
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

function foldNotice(
  items: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'context_reset' | 'session_notice' }>,
  turnId: string,
  at: number,
  stampAt: number | undefined
): TranscriptItem[] {
  const base = finalizeOpenThinking(items, at);
  const seq = nextSeq(base);
  const id = event.kind === 'context_reset'
    ? makeContextResetId(turnId)
    : makeSessionNoticeId(turnId, event.code) + (event.code === 'provider-notice' ? `:${seq}` : '');
  // Reset and configuration notices are deduplicated; each provider notice is a distinct occurrence.
  const row: TranscriptContextReset | TranscriptSessionNotice = event.kind === 'context_reset'
    ? { kind: 'context-reset', id, seq, reason: event.reason, at: stampAt ?? at }
    : {
        kind: 'session-notice', id, seq, code: event.code, detail: event.detail,
        ...(event.effectiveValue !== undefined ? { effectiveValue: event.effectiveValue } : {}),
        ...(event.title !== undefined ? { title: event.title } : {}),
        ...(stampAt !== undefined ? { at: stampAt } : {}),
      };
  return normalizeToolStructure(base.some((item) => item.kind === row.kind && item.id === id) ? base : [...base, row], turnId);
}

function foldCompletion(
  items: TranscriptItem[],
  event: Extract<FoldEvent, { kind: 'subagent_done' | 'background_command_done' }>,
  turnId: string,
  at: number
): TranscriptItem[] {
  const base = finalizeOpenThinking(items, at);
  // A completion row has its own ID. Later notifications update that row, preserving the launch row.
  const prefix = event.kind === 'subagent_done' ? 'task-notification' : 'command-done';
  const toolCallId = `${prefix}:${event.toolCallId}`;
  const id = makeToolId(turnId, toolCallId);
  const existing = base.find((item) => isToolCallItem(item) && item.id === id);
  const identity = { id, seq: existing?.seq ?? nextSeq(base), toolCallId, launchToolCallId: event.toolCallId };
  const summary = event.summary !== undefined ? { summary: event.summary } : {};
  const name = event.name ?? '';
  // Delivery status describes the notification; the actual result is its outcome.
  const row: ToolCallItem = event.kind === 'subagent_done'
    ? {
        ...(existing?.kind === 'subagent-done-tool-call' ? existing : {}),
        kind: 'subagent-done-tool-call', ...identity, agentId: event.agentId, title: name, name,
        status: ['completed', 'failed', 'stopped'].includes(event.status) ? 'done' : 'running',
        outcome: event.status === 'failed' || event.status === 'stopped' ? event.status : 'completed',
        ...summary,
        ...(event.outputText !== undefined ? { outputText: event.outputText } : {}),
        ...(event.outputFile !== undefined ? { outputFile: event.outputFile } : {}),
      }
    : {
        ...(existing?.kind === 'background-command-done-tool-call' ? existing : {}),
        kind: 'background-command-done-tool-call', ...identity, title: name, name,
        status: 'done', outcome: event.outcome, ...summary,
      };
  return normalizeToolStructure(upsertToolCallItem(base, row), turnId);
}

/** Streamed messages and thinking stay at the top level; missing rows go through the tree builder. */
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
        ...(event.files ? { files: event.files } : {}),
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
      case 'thinking':
        return item.status === 'thinking'
          ? { ...item, status: 'done' as const, durationMs: at - item.startedAt }
          : item;
      // The provider owns compaction state; committing a turn does not complete a compaction.
      case 'message':
      case 'compaction':
      case 'context-reset':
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
