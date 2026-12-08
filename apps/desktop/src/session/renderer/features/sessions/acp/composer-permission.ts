import type { ComposerPermissionRequest } from '@gugu/session-ui/react/components';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import type { AcpChatStore } from './acp-chat-store';

type QueueItem = AcpChatStore['permissionQueue'][number];
type Translate = (key: SessionMessageLookupKey, values?: Record<string, string | number>) => string;

/**
 * A pending request as either end holds it: the runtime's own (`toolCall` present) or the host timeline's settlement
 * (`tool`, and `detail` already written out).
 */
export type ApprovalSource = Pick<QueueItem, 'requestId' | 'toolCallId' | 'waitKind' | 'title' | 'description' | 'options' | 'toolCall' | 'subject'>
  & { tool?: string; detail?: string };

/** Map a pending request to the approval card the composer shows in its place. */
export function toComposerPermission(
  req: ApprovalSource | undefined,
  translate: Translate,
  inTranscript: (toolCallId: string) => boolean = () => false,
  harness?: string | null,
): ComposerPermissionRequest | null {
  // 计划审批画在流里的计划卡上，选项也在卡上（#7139）⇒ 卡已在流里时输入框上不再出这一条。
  if (!req || (req.waitKind === 'plan' && req.toolCallId !== null && inTranscript(req.toolCallId))) return null;
  const optionLabel = (kind: string): string | undefined => {
    switch (kind) {
      case 'allow_once':
        return translate('composer.allowOnce');
      case 'allow_always':
        // @@@claude-allow-always - Claude's adapter writes this answer into the project's .claude/settings.local.json
        // (a standing rule), not the session: the button says so. Every other harness keeps it to the session.
        return translate(harness === 'claude' ? 'composer.allowAlwaysProject' : 'composer.allowAlways');
      case 'reject_once':
        return translate('composer.rejectOnce');
      default:
        return undefined;
    }
  };
  // A label must name exactly one option: a question's options are the provider's own choices, and a request offering
  // two options of one kind keeps their names — Hermes' "this session" and "always" are both allow_always, and Claude's
  // plan review offers three allow_always ("…clear context and use auto mode", "…use auto mode", "…bypass permissions").
  const shared = (kind: string) => req.options.filter((option) => option.kind === kind).length > 1;
  const question = req.waitKind === 'question';
  const detail = question ? undefined : approvalDetail(req);
  return {
    requestId: req.requestId,
    title: question ? req.title : approvalHeading(req, translate),
    detail,
    // The explanation stays only when the detail does not already say it (a command's own description).
    description: req.description && !(detail && detail.includes(req.description.trim())) ? req.description : undefined,
    options: req.options.map((o) => ({
      optionId: o.optionId,
      name: o.name,
      kind: o.kind,
      label: question || shared(o.kind) ? undefined : optionLabel(o.kind),
    })),
  };
}

/**
 * The card's question, by what the call is, the same on every harness: a call the agent names (Claude's `Bash`, an MCP
 * tool) is 「允许 Bash？」; an unnamed command 「运行命令？」, an unnamed file change 「应用文件改动？」; anything else
 * keeps the request's own title.
 */
function approvalHeading(req: ApprovalSource, translate: Translate): string {
  const call = req.toolCall;
  // A settlement's `tool` falls back to the title when the provider names no tool (a Codex command): not a name then.
  const named = call ? (call.kind === 'mcp-tool-call' ? req.title : call.toolName) : req.tool !== req.title ? req.tool : undefined;
  if (named) return translate('composer.approvalAllowTool', { tool: named });
  if (call?.kind === 'execute-tool-call' || req.subject?.type === 'command') return translate('composer.approvalRunCommand');
  if (call?.kind === 'patch-tool-call') return translate('composer.approvalApplyChanges');
  return req.title || translate('composer.approvalRequested');
}

/** The monospace body: the command; the files a change touches, then its diff; else the call's arguments on one line. */
function approvalDetail(req: ApprovalSource): string | undefined {
  const call = req.toolCall;
  const command = (call?.kind === 'execute-tool-call' ? call.command : undefined)
    ?? (typeof req.subject?.command === 'string' ? req.subject.command : undefined)
    ?? inputField(call?.rawInput, 'command');
  if (command) return command.trim();
  if (call?.kind === 'patch-tool-call') {
    const diffs = diffBlocks(call.contentBlocks ?? []);
    const files = diffs.flatMap((diff) => diff.changes).map((change) =>
      [change.operation, typeof change.oldPath === 'string' ? `${change.oldPath} -> ` : '', typeof change.path === 'string' ? change.path : '']
        .join(' ').replace(/\s+/g, ' ').trim());
    const patches = diffs.map((diff) => diff.patch?.text).filter((text): text is string => !!text);
    const text = [files.join('\n'), ...patches].filter(Boolean).join('\n\n');
    if (text) return text;
    return call.locations?.map((location) => location.path).join('\n') || undefined;
  }
  return compactInput(call?.rawInput) ?? req.detail;
}

function inputField(rawInput: string | undefined, field: string): string | undefined {
  const value = parsed(rawInput)?.[field];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function compactInput(rawInput: string | undefined): string | undefined {
  const value = parsed(rawInput);
  if (value) return Object.keys(value).length ? JSON.stringify(value) : undefined;
  return rawInput?.trim() || undefined;
}

function parsed(rawInput: string | undefined): Record<string, unknown> | null {
  if (!rawInput) return null;
  try {
    const value: unknown = JSON.parse(rawInput);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

type DiffBlock = { changes: Array<Record<string, unknown> & { operation: string }>; patch?: { text: string } | null };

/** The diff blocks of a file change, nested ones included (the shape `projectToolContent` reads). */
function diffBlocks(content: readonly unknown[]): DiffBlock[] {
  const found: DiffBlock[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const block = value as Record<string, unknown>;
    if (block.type === 'diff' && Array.isArray(block.changes)) found.push(block as unknown as DiffBlock);
    else if (block.content !== undefined) visit(block.content);
  };
  content.forEach(visit);
  return found;
}
