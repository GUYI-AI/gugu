import { foldEntityContent, patchEntityMeta, type EntityContent } from '../models/entity-content';
import { projectToolContent, payloadWithoutImages, withoutToolImages } from '../models/tool-payload';
import type { ToolCallItem } from '../models/turns';
import type { NormalizedEvent } from './normalized-event';

type ToolEvent = Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_update' }>;

/** Restore separately stored pictures before appending, preserving images already in legacy blocks. */
function priorContent(item: ToolCallItem): EntityContent[] {
  const blocks = item.contentBlocks
    ?? (item.outputText !== undefined ? [{ type: 'content', content: { type: 'text', text: item.outputText } }] : []);
  if (!item.images?.length || projectToolContent(blocks).images.length) return blocks;
  return [...blocks, ...item.images.map(image => ({ type: 'content', content: { type: 'image', ...image } }))];
}

function patchFields(next: ToolCallItem, event: ToolEvent, keys: readonly (keyof ToolEvent)[]): void {
  const fields = next as unknown as Record<string, unknown>;
  for (const key of keys) {
    const value = event[key];
    if (value === null) delete fields[key];
    else if (value !== undefined) fields[key] = value;
  }
}

/** Only an update carries an answer, and an answer once given is never cleared. */
function patchApproval(next: ToolCallItem, event: ToolEvent): void {
  if (event.kind === 'tool_update' && event.approval) next.approval = event.approval;
}

/**
 * The command a shell call ran, when its input names one as text. Claude Code titles every Bash call 「Bash」 and sends
 * `{"command":"cat x"}` with it, sometimes only in a later update: the command is what the row is about, ❌ the tool name.
 */
export function commandOfToolInput(rawInput: string | null | undefined): string | undefined {
  if (!rawInput) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawInput);
    const command = parsed && typeof parsed === 'object' ? (parsed as { command?: unknown }).command : undefined;
    return typeof command === 'string' && command.trim() ? command : undefined;
  } catch {
    return undefined;
  }
}

/** Omission keeps state; null removes state, including every derived display field. */
export function patchToolEntity(item: ToolCallItem, event: ToolEvent): ToolCallItem {
  const next = { ...item };
  patchFields(next, event, ['toolName', 'toolKind', 'rawInput', 'rawOutput', 'inputSummary', 'terminalId', 'exitStatus', 'parentToolCallId', 'backgroundTaskId', 'backgroundTaskDone']);
  patchApproval(next, event);
  if (event.title !== undefined) next.title = event.title ?? '';
  const command = next.kind === 'execute-tool-call' ? commandOfToolInput(event.rawInput) : undefined;
  if (command && next.kind === 'execute-tool-call') next.command = command;
  if (event.locations !== undefined) {
    next.locations = event.locations ?? [];
    if (next.kind === 'read-tool-call') {
      const location = next.locations.at(0);
      if (location) next.path = location.path;
      else delete next.path;
    }
  }
  if (event.status !== undefined) next.status = event.status === null ? 'unknown' : event.status === 'completed' ? 'done' : event.status === 'failed' ? 'error' : 'running';
  const meta = patchEntityMeta(item._meta, event._meta);
  if (meta === undefined) delete next._meta;
  else next._meta = meta;

  patchToolContent(next, item, event);
  // #980/#6020 Provider result text can repeat the full base64 (Claude source.data, Codex data). A visible image already owns those bytes.
  // Display images already carry the provider's base64. Strip any duplicate from its text payload.
  const images = next.images;
  if (images?.length && [event.rawOutput, event.outputText, event.contentBlocks, event.images].some(value => value !== undefined)) {
    if (next.rawOutput) next.rawOutput = payloadWithoutImages(next.rawOutput, images);
    if (next.outputText) next.outputText = payloadWithoutImages(next.outputText, images);
  }
  return next;
}

function patchToolContent(next: ToolCallItem, item: ToolCallItem, event: ToolEvent): void {
  if (event.contentBlocks === undefined) return patchFields(next, event, ['outputText', 'images']);
  const mode = event.kind === 'tool_update' ? event.contentMode ?? 'replace' : 'replace';
  const content = foldEntityContent(mode === 'append' ? priorContent(item) : [], event.contentBlocks, mode);
  const projection = projectToolContent(content);
  next.contentBlocks = projection.images.length ? withoutToolImages(content) : content;
  delete next.outputText;
  delete next.images;
  const fields = next as unknown as Record<string, unknown>;
  delete fields.terminalId;
  if (projection.terminalId !== undefined) fields.terminalId = projection.terminalId;
  if (projection.outputText !== undefined) next.outputText = projection.outputText;
  if (projection.images.length) next.images = projection.images;
}
