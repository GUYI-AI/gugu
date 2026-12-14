import type { ComposerPermissionRequest } from '@gugu/session-ui/react/components';
import { describeToolCall } from '@gugu/session-core/session-record/live-requests';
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

/** The button for each answer kind. A refusal is per request (the card offers no standing "always deny"). */
const OPTION_LABEL: Partial<Record<string, SessionMessageLookupKey>> = {
  allow_once: 'composer.allowOnce',
  allow_always: 'composer.allowAlways',
  reject_once: 'composer.rejectOnce',
};

/**
 * What an allow-always answer keeps, where a harness keeps it somewhere other than the session: Claude's adapter writes
 * it into the project's `.claude/settings.local.json` (a standing rule), so its button says so.
 */
const ALLOW_ALWAYS_LABEL: Partial<Record<string, SessionMessageLookupKey>> = { claude: 'composer.allowAlwaysProject' };

/** Map a pending request to the approval card the composer shows in its place. */
export function toComposerPermission(
  req: ApprovalSource | undefined,
  translate: Translate,
  inTranscript: (toolCallId: string) => boolean = () => false,
  harness?: string | null,
): ComposerPermissionRequest | null {
  // 计划审批画在流里的计划卡上，选项也在卡上（#7139）⇒ 卡已在流里时输入框上不再出这一条。
  if (!req || (req.waitKind === 'plan' && req.toolCallId !== null && inTranscript(req.toolCallId))) return null;
  const labels: typeof OPTION_LABEL = { ...OPTION_LABEL, allow_always: (harness && ALLOW_ALWAYS_LABEL[harness]) || OPTION_LABEL.allow_always };
  // A label must name exactly one option: a question's options are the provider's own choices, and a request offering
  // two options of one kind keeps their names — Hermes' "this session" and "always" are both allow_always, and Claude's
  // plan review offers three allow_always ("…clear context and use auto mode", "…use auto mode", "…bypass permissions").
  const shared = (kind: string) => req.options.filter((option) => option.kind === kind).length > 1;
  const question = req.waitKind === 'question';
  // The same "what it will touch" the host writes on the settlement for the phone (`describeToolCall`).
  const detail = question ? undefined : (req.toolCall && describeToolCall(req.toolCall)?.trim()) || req.detail;
  return {
    requestId: req.requestId,
    title: question ? req.title : approvalHeading(req, translate),
    detail,
    // The explanation stays only when the detail does not already say it (a command's own description).
    description: req.description && !(detail && detail.includes(req.description.trim())) ? req.description : undefined,
    options: req.options.map((o) => {
      const key = question || shared(o.kind) ? undefined : labels[o.kind];
      return { optionId: o.optionId, name: o.name, kind: o.kind, label: key && translate(key) };
    }),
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
