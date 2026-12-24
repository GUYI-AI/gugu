import type { ComposerPermissionRequest } from '@gugu/session-ui/react/components';
import { projectToolContent } from '@gugu/session-core/acp/client';
import type { ApprovalFacts } from '@gugu/session-core/session-record/contract';
import { approvalFacts, describeToolCall } from '@gugu/session-core/session-record/live-requests';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import type { AcpChatStore } from './acp-chat-store';

type QueueItem = AcpChatStore['permissionQueue'][number];
type Translate = (key: SessionMessageLookupKey, values?: Record<string, string | number>) => string;

/**
 * A pending request as either end holds it: the runtime's own (`toolCall` present) or the host timeline's settlement
 * (`tool`, `detail` already written out, and what it is about as the host read it).
 */
type ApprovalSource = Pick<QueueItem, 'requestId' | 'toolCallId' | 'waitKind' | 'title' | 'description' | 'options' | 'toolCall' | 'subject'>
  & { tool?: string; detail?: string } & ApprovalFacts;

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
  const options = req.options.map((o) => {
    const key = question || shared(o.kind) ? undefined : labels[o.kind];
    return { optionId: o.optionId, name: o.name, kind: o.kind, label: key && translate(key) };
  });
  if (question) return { requestId: req.requestId, title: req.title, description: req.description, options };
  const facts = req.toolCall ? approvalFacts(req.title, req.toolCall, req.subject) : req.about ? req : olderHostFacts(req.subject);
  const title = approvalHeading(req, facts, translate);
  const detail = shownDetail(req, title);
  const diff = changeLines(req.toolCall);
  return {
    requestId: req.requestId,
    title,
    about: req.waitKind === 'plan' ? 'plan' : facts.about ?? 'command',
    detail,
    ...(diff.length ? { diff } : {}),
    description: explanation(req, title, detail),
    options,
  };
}

/**
 * The same "what it will touch" the host writes on the settlement for the phone (`describeToolCall`). The host leaves it
 * out where it only repeats the request's title (a command the request is titled with): where the card's heading does
 * not say that title, it is what would run.
 */
function shownDetail(req: ApprovalSource, heading: string): string | undefined {
  if (req.toolCall) return describeToolCall(req.toolCall)?.trim() || req.detail;
  return req.detail || (req.title && !heading.includes(req.title) ? req.title : undefined);
}

/** An older computer's settlement says nothing about what the request is; its subject still does. */
function olderHostFacts(subject: ApprovalSource['subject']): ApprovalFacts {
  const kind = subject?.type === 'tool_call' ? (subject.toolCall as { kind?: unknown } | undefined)?.kind : undefined;
  if (subject?.type === 'command' || kind === 'execute') return { about: 'command' };
  return kind === 'edit' ? { about: 'edit' } : {};
}

/** The explanation, less what the title or the command already says. */
function explanation(req: ApprovalSource, title: string, detail: string | undefined): string | undefined {
  const subject = req.subject?.type === 'command' ? req.subject : undefined;
  let text = req.description ?? '';
  // A command's description arrives as words, command and folder on lines of their own (`permissionDescription`).
  for (const part of [subject?.cwd, subject?.command, detail, title]) {
    if (typeof part === 'string' && part && (text === part || text.endsWith(`\n${part}`))) text = text.slice(0, -part.length).trim();
  }
  return text && !(detail && detail.includes(text)) ? text : undefined;
}

/**
 * One line saying what will be done: a command by the agent's own sentence for it, a file change by its file, a call
 * the agent names (an MCP tool) as 「允许 X？」; anything else keeps the request's own title.
 */
function approvalHeading(req: ApprovalSource, facts: ApprovalFacts, translate: Translate): string {
  if (facts.about === 'command') return facts.purpose ?? translate('composer.approvalRunCommand');
  if (facts.about === 'edit') {
    const files = facts.files ?? [];
    if (files.length === 1) return translate('composer.approvalEditFile', { file: files[0]!.split(/[/\\]/).pop()! });
    return files.length ? translate('composer.approvalEditFiles', { count: files.length }) : translate('composer.approvalApplyChanges');
  }
  const call = req.toolCall;
  // A settlement's `tool` falls back to the title when the provider names no tool: not a name then.
  const named = call ? (call.kind === 'mcp-tool-call' ? req.title : call.toolName) : req.tool !== req.title ? req.tool : undefined;
  return named ? translate('composer.approvalAllowTool', { tool: named }) : req.title || translate('composer.approvalRequested');
}

/** The lines of a file change's hunks, each led by `+`, `-` or a space. */
function changeLines(call: ApprovalSource['toolCall']): string[] {
  if (call?.kind !== 'patch-tool-call') return [];
  return projectToolContent(call.contentBlocks ?? []).diffs.flatMap(({ patch }) => {
    if (patch?.format !== 'git_patch') return [];
    let inHunk = false;
    return patch.text.split('\n').filter((line) => {
      if (line.startsWith('@@')) inHunk = true;
      else if (line.startsWith('diff --git ')) inHunk = false;
      else return inHunk && /^[ +-]/.test(line);
      return false;
    });
  });
}
