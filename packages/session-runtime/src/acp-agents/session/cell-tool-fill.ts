import type { NormalizedEvent, ToolCallItem, ToolNode } from '@gugu/session-core/acp';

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
