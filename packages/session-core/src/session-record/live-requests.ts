import { changedFilePaths } from '../acp/models/file-patch';
import { diffLines, projectToolContent } from '../acp/models/tool-payload';
import { permissionTitle, permissionDescription, type AcpPermissionRequest } from '../acp/models/permissions';
import { toolCallName, type ToolApproval, type ToolCallItem } from '../acp/models/turns/tool-calls';
import type { ApprovalFacts, PendingRequest, SettlementOption } from './contract';
import type { PermissionSubject } from '../acp/models/permissions';

/**
 * ACP 的一条 `session/request_permission` → 时间线认得的一条待结算。
 *
 * 这条请求**不在会话记录里**（它是请求应答，只有当时连着的那个 ACP 客户端看得见），
 * 所以宿主要把活运行时里的它同步进时间线，手机才画得出卡。
 *
 * `optionId` 原样取 provider 给的那个字符串 —— 回答时要一字不差发回 `resolvePermission`。
 * ❌ 不许按序号或文案另造一个（契约 `SettlementOption` 上写死了这条）。
 */

/** 卡片副标题的长度上限。整份 diff / 整个文件正文没必要经 Realtime 发到手机上。 */
const DETAIL_LIMIT = 300;

function clip(text: string): string {
  const body = text.trim();
  return body.length <= DETAIL_LIMIT ? body : `${body.slice(0, DETAIL_LIMIT)}…`;
}

/**
 * 「它到底要动什么」。
 *
 * 光有 title（"Write"、"Bash"）不够让人在手机上判断该不该批 —— 要批的是**哪个文件**、
 * **哪条命令**。按 kind 取那一个决定性的字段，取不到就退回 provider 自己的 `inputSummary`。
 */
export function describeToolCall(toolCall: ToolCallItem): string | undefined {
  switch (toolCall.kind) {
    case 'execute-tool-call':
      return toolCall.command ?? toolCall.inputSummary;
    case 'read-tool-call':
      return toolCall.path ?? toolCall.resource ?? toolCall.inputSummary;
    case 'patch-tool-call':
      return changedFilePaths(projectToolContent(toolCall.contentBlocks ?? []).diffs).join(', ') || toolCall.inputSummary;
    case 'search-tool-call':
      return toolCall.query;
    case 'web-fetch-tool-call':
      return toolCall.url;
    case 'spawn-subagent-tool-call':
      return toolCall.name;
    case 'mcp-tool-call':
      // MCP 调用没有一个决定性的字段:要做什么全在入参里(Claude Code 原生客户端也是带着入参显示)。
      return toolCall.inputSummary ?? toolCall.rawInput;
    case 'create-plan-tool-call':
      return toolCall.inputSummary;
    case 'unknown-tool-call':
      return toolCall.inputSummary ?? toolCall.name;
  }
}

/** A string field of a call's input, which the record keeps as JSON text. */
function inputText(rawInput: string | undefined, field: string): string | undefined {
  try {
    const value = (JSON.parse(rawInput ?? 'null') as Record<string, unknown> | null)?.[field];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Titles harnesses give a command they have no sentence for. */
const UNSAID_COMMAND_TITLES = new Set(['Command', 'Command execution']);

/**
 * What an approval is about, for its card: a command or a file change, the agent's own sentence for a command, and the
 * files changed. The sentence is the call's `description` (Claude), else a title that is not just the command (Codex
 * titles a request with its reason).
 */
export function approvalFacts(title: string, toolCall: ToolCallItem | undefined, subject?: PermissionSubject | null): ApprovalFacts {
  if (toolCall?.kind === 'patch-tool-call') {
    const files = changedFilePaths(projectToolContent(toolCall.contentBlocks ?? []).diffs);
    return { about: 'edit', ...(files.length ? { files } : {}) };
  }
  const call = toolCall?.kind === 'execute-tool-call' ? toolCall : undefined;
  if (!call && subject?.type !== 'command') return {};
  const command = call?.command ?? (subject?.type === 'command' && typeof subject.command === 'string' ? subject.command : undefined);
  const named = !!command && !!title && !title.includes(command) && !UNSAID_COMMAND_TITLES.has(title) && title !== call?.toolName;
  const purpose = inputText(toolCall?.rawInput, 'description') ?? (named ? title : undefined);
  return { about: 'command', ...(purpose ? { purpose } : {}) };
}

/** The tool an agent named on a request that is neither a command nor a file change. */
export function namedTool(title: string, toolCall: ToolCallItem | undefined): string | undefined {
  return toolCall?.kind === 'mcp-tool-call' ? title : toolCall?.toolName;
}

/** The line that heads an approval card; each renderer says it from its own catalogue. */
export type ApprovalHeadline =
  /** The agent's own sentence for a command, else the request's title. */
  | { kind: 'said'; text: string }
  | { kind: 'runCommand' | 'changeFiles' | 'requested' }
  | { kind: 'editFile'; file: string }
  | { kind: 'editFiles'; count: number }
  | { kind: 'allowTool'; tool: string };

export function approvalHeadline(facts: ApprovalFacts, named: string | undefined, title: string | undefined): ApprovalHeadline {
  if (facts.about === 'command') return facts.purpose ? { kind: 'said', text: facts.purpose } : { kind: 'runCommand' };
  if (facts.about === 'edit') {
    const files = facts.files ?? [];
    if (files.length === 1) return { kind: 'editFile', file: files[0]!.split(/[/\\]/).pop()! };
    return files.length ? { kind: 'editFiles', count: files.length } : { kind: 'changeFiles' };
  }
  if (named) return { kind: 'allowTool', tool: named };
  return title ? { kind: 'said', text: title } : { kind: 'requested' };
}

/** The most lines of a refused change an answered card keeps in the journal. */
const APPROVAL_DIFF_LINES = 200;

/** What the answered card keeps of a request (`ToolApproval`); nothing when the option is not one it offered. */
export function toolApproval(request: AcpPermissionRequest, optionId: string, note?: string): ToolApproval | undefined {
  const answer = request.options.find((option) => option.optionId === optionId)?.kind;
  if (!answer) return undefined;
  const title = permissionTitle(request);
  const facts = approvalFacts(title, request.toolCall, request.subject);
  const named = facts.about ? undefined : namedTool(title, request.toolCall);
  const refused = answer.startsWith('reject') && request.toolCall?.kind === 'patch-tool-call' ? request.toolCall : undefined;
  const lines = refused ? diffLines(refused.contentBlocks ?? []) : [];
  const diff = lines.length > APPROVAL_DIFF_LINES ? [...lines.slice(0, APPROVAL_DIFF_LINES), '…'] : lines;
  return { title, ...facts, ...(named ? { named } : {}), answer, ...(note ? { note } : {}), ...(diff.length ? { diff } : {}) };
}

export function permissionToPendingRequest(request: AcpPermissionRequest): PendingRequest {
  const options: SettlementOption[] = request.options.map((option) => ({
    optionId: option.optionId,
    name: option.name,
    ...(option.kind ? { kind: option.kind } : {})
  }));
  const title = permissionTitle(request);
  const detail = (permissionDescription(request) ?? (request.toolCall ? describeToolCall(request.toolCall) : undefined))?.trim();
  return {
    itemId: request.requestId,
    // ACP 这条通道上问的永远是「准不准做这件事」。提问（从几项里挑一个）在协议上不是
    // requestPermission，本仓今天也没有从宿主结算它的口（write-bridge 对它 fail loud）。
    kind: 'permission',
    origin: { source: 'harness-permission' },
    title,
    ...(request.toolCall ? { tool: toolCallName(request.toolCall) } : {}),
    ...(request.subject !== undefined ? { subject: request.subject } : {}),
    ...(detail && detail !== title ? { detail: clip(detail) } : {}),
    ...approvalFacts(title, request.toolCall ?? undefined, request.subject),
    options
  };
}
