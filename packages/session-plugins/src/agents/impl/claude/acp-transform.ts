import { decodeV2SessionUpdate, type NormalizedEvent, type SessionUsage } from '@gugu/session-core/acp';

type UsageEvent = Extract<NormalizedEvent, { kind: 'usage' }>;
type ToolEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>;

/** Each connection retains the tool names its own producer actually reported. */
export function createClaudeSessionDecoder(): (raw: unknown) => NormalizedEvent {
  const toolNames = new Map<string, string>();
  return (raw: unknown): NormalizedEvent => {
    const event = decodeV2SessionUpdate(raw);
    const meta = (raw as { _meta?: Record<string, unknown> })._meta;
    // 桥接从无标题的 session_info_update 转发 SDK hook 的 transcript_path。
    const path = (meta?.claudeCode as { transcriptPath?: unknown } | undefined)?.transcriptPath;
    if (event.kind === 'ignored' && typeof path === 'string' && path
      && (raw as { sessionUpdate?: unknown }).sessionUpdate === 'session_info_update') return { kind: 'transcript_path', path };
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
  const estimate = meta?.['_claude/contextWindowEstimated'] === true ? { contextSize: 0 } : {};
  return { ...event, usage: { ...event.usage, ...estimate, ...(rateLimit ? { rateLimit } : {}) } };
}

function claudeTool(raw: unknown, event: ToolEvent, meta: Record<string, unknown> | undefined, toolNames: Map<string, string>): NormalizedEvent {
  const claude = meta?.claudeCode as Record<string, unknown> | undefined;
  const parentToolCallId = typeof claude?.parentToolUseId === 'string'
    ? claude.parentToolUseId : event.parentToolCallId ?? null;
  if (typeof event.toolName === 'string') toolNames.set(event.toolCallId, event.toolName);
  const name = event.toolName ?? toolNames.get(event.toolCallId) ?? claude?.toolName;
  if (name === 'Agent' || name === 'Task') return claudeSubagent(raw, event, claude?.toolResponse, parentToolCallId);
  return parentToolCallId === event.parentToolCallId ? event : { ...event, parentToolCallId };
}

function claudeSubagent(raw: unknown, event: ToolEvent, response: unknown, parentToolCallId: string | null): NormalizedEvent {
  const result = response as Record<string, unknown> | null | undefined;
  const input = (raw as { rawInput?: { description?: unknown; model?: unknown } }).rawInput;
  const summary = typeof input?.description === 'string' ? { inputSummary: input.description } : {};
  // Until the producer identifies a child, this is only a tool with launch arguments.
  if (typeof result?.agentId !== 'string') return { ...event, parentToolCallId, ...summary };
  const title = typeof result.description === 'string' ? result.description
    : event.title && event.title !== 'Agent' && event.title !== 'Task' ? event.title : undefined;
  const model = typeof result.resolvedModel === 'string' ? result.resolvedModel : input?.model;
  return { kind: 'subagent', toolCallId: event.toolCallId, status: event.status ?? null, parentToolCallId, ...summary,
    ...(title !== undefined ? { title } : {}),
    ...(event.rawInput != null ? { rawInput: event.rawInput } : {}),
    ...(event.rawOutput != null ? { rawOutput: event.rawOutput } : {}),
    ...(event.outputText != null ? { outputText: event.outputText } : {}), agentId: result.agentId,
    ...(result.isAsync === true ? { background: true } : {}),
    ...(typeof result.outputFile === 'string' ? { outputFile: result.outputFile } : {}),
    ...(typeof model === 'string' ? { model } : {}),
  };
}
