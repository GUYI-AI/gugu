import { withoutSessionContext, type NormalizedEvent, type ToolCallItem, type ToolNode, type TranscriptTurn } from '@gugu/session-core/acp';

export type ToolUpdateEvent = Extract<NormalizedEvent, { kind: 'tool_update' }>;
/** 补流里那一行的来源:请求解码出的那条更新，或待批请求里的那一行。 */
export type FillSource = Pick<ToolCallItem, 'toolCallId' | 'rawInput' | 'outputText' | 'toolName'> & { contentBlocks?: ToolUpdateEvent['contentBlocks'] };

/** 流里那一行的 rawInput 没有内容:缺席、空串,或空对象(qwen 的准备帧就是 `{}`)。 */
export function isEmptyPayload(value: string | undefined): boolean {
  const text = value?.trim() ?? '';
  return text === '' || text === '{}';
}

export function findToolCall(
  items: Array<ToolNode | { kind: string; id: string }>,
  id: string,
  toolCallId: string
): ToolCallItem | undefined {
  for (const item of items) {
    if (item.kind.endsWith('-tool-call') && 'toolCallId' in item) {
      if (item.id === id || item.toolCallId === toolCallId) return item as ToolCallItem;
      const found = findToolCall((item as ToolCallItem).children ?? [], id, toolCallId);
      if (found) return found;
    } else if (item.kind === 'tool-group' && 'children' in item) {
      const found = findToolCall(item.children as ToolNode[], id, toolCallId);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Replayed history without the session context Gugu sent in front of a prompt (`@@@replay-is-history`): an agent
 * replays it as the person's words, as one message of its own (Antigravity ACP 1.2.1) or joined with theirs.
 */
export function withoutReplayedContext(turns: readonly TranscriptTurn[]): TranscriptTurn[] {
  return turns.map((turn) => {
    let changed = false;
    const items = turn.items.flatMap((item) => {
      if (item.kind !== 'message' || item.role !== 'user') return [item];
      const text = withoutSessionContext(item.text);
      if (text === item.text) return [item];
      changed = true;
      return text ? [{ ...item, text, content: [{ type: 'text' as const, text }] }] : [];
    });
    return changed ? { ...turn, items } : turn;
  });
}
