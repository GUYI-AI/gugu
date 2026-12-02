import { decodeV2SessionUpdate, type NormalizedEvent, type SessionUsage } from '@gugu/session-core/acp';

type UsageEvent = Extract<NormalizedEvent, { kind: 'usage' }>;
type ToolEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>;
type ToolMetadata = {
  parentToolUseId?: unknown;
  toolName?: unknown;
  toolResponse?: { agentId?: unknown; isAsync?: unknown; description?: unknown;
    outputFile?: unknown; resolvedModel?: unknown };
};

/** Each connection retains the tool names its own producer actually reported. */
export function createClaudeSessionDecoder(): (raw: unknown) => NormalizedEvent {
  const toolNames = new Map<string, string>();
  return (raw: unknown): NormalizedEvent => {
    const event = decodeV2SessionUpdate(raw);
    const meta = (raw as { _meta?: Record<string, unknown> })._meta;
    // 桥接(1.6.1 起)把 SDK hook 的 `transcript_path` 只带在一条无标题的 `session_info_update._meta.claudeCode` 上转来:
    // 包装器在进程里设的配置目录只有 Claude 自己知道。
    if (event.kind === 'ignored' && (raw as { sessionUpdate?: unknown }).sessionUpdate === 'session_info_update') {
      const path = (meta?.claudeCode as { transcriptPath?: unknown } | undefined)?.transcriptPath;
      if (typeof path === 'string' && path) return { kind: 'transcript_path', path };
    }
    if (event.kind === 'usage') return claudeUsage(event, meta);
    if (event.kind === 'tool_call' || event.kind === 'tool_update') return claudeTool(raw, event, meta, toolNames);
    return event;
  };
}

function claudeUsage(event: UsageEvent, meta: Record<string, unknown> | undefined): UsageEvent {
  const limit = meta?.['_claude/rateLimit'] as Record<string, unknown> | undefined;
  const status = limit?.status;
  const number = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
  const resetsAt = number(limit?.resetsAt);
  const rateLimit: SessionUsage['rateLimit'] = status === 'allowed' || status === 'allowed_warning' || status === 'rejected'
    ? { status, resetsAt: resetsAt === null ? null : resetsAt * 1000,
        window: typeof limit?.rateLimitType === 'string' ? limit.rateLimitType : null,
        utilization: number(limit?.utilization) }
    : null;
  return { ...event, usage: { ...event.usage,
    ...(meta?.['_claude/contextWindowEstimated'] === true ? { contextSize: 0 } : {}),
    ...(rateLimit ? { rateLimit } : {}) } };
}

function claudeTool(
  raw: unknown, event: ToolEvent, meta: Record<string, unknown> | undefined, toolNames: Map<string, string>,
): NormalizedEvent {
  const claude = meta?.claudeCode as ToolMetadata | undefined;
  const parentToolCallId = typeof claude?.parentToolUseId === 'string'
    ? claude.parentToolUseId : event.parentToolCallId ?? null;
  if (typeof event.toolName === 'string') toolNames.set(event.toolCallId, event.toolName);
  const name = event.toolName ?? toolNames.get(event.toolCallId) ?? claude?.toolName;
  const result = claude?.toolResponse;
  if (name === 'Agent' || name === 'Task') return claudeSubagent(raw, event, result, parentToolCallId);
  if (parentToolCallId !== event.parentToolCallId) return { ...event, parentToolCallId };
  return event;
}

function claudeSubagent(
  raw: unknown, event: ToolEvent, result: ToolMetadata['toolResponse'], parentToolCallId: string | null,
): NormalizedEvent {
  const input = (raw as { rawInput?: { description?: unknown; model?: unknown } }).rawInput;
  // Until the producer identifies a child, this is only a tool with launch arguments.
  if (typeof result?.agentId !== 'string') return { ...event, parentToolCallId,
    ...(typeof input?.description === 'string' ? { inputSummary: input.description } : {}) };
  const title = typeof result?.description === 'string' ? result.description
    : event.title && event.title !== 'Agent' && event.title !== 'Task' ? event.title : undefined;
  return { kind: 'subagent', toolCallId: event.toolCallId, status: event.status ?? null, parentToolCallId,
    ...(title !== undefined ? { title } : {}),
    ...(typeof input?.description === 'string' ? { inputSummary: input.description } : {}),
    ...(event.rawInput != null ? { rawInput: event.rawInput } : {}),
    ...(event.rawOutput != null ? { rawOutput: event.rawOutput } : {}),
    ...(event.outputText != null ? { outputText: event.outputText } : {}),
    agentId: result.agentId,
    ...claudeChildDetails(result, input),
  };
}

function claudeChildDetails(result: NonNullable<ToolMetadata['toolResponse']>, input: { model?: unknown } | undefined) {
  return {
    ...(result?.isAsync === true ? { background: true } : {}),
    ...(typeof result?.outputFile === 'string' ? { outputFile: result.outputFile } : {}),
    ...(typeof result?.resolvedModel === 'string' ? { model: result.resolvedModel }
      : typeof input?.model === 'string' ? { model: input.model } : {}),
  };
}
