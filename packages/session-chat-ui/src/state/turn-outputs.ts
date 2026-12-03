import type { ChatItem, FileChangeSummaryItem, ToolStatus, TurnOutput, TurnOutputsItem } from '../model';
import { isListedInSummary } from './file-change-summary';
import { openedFilePath, type OpenedEntry } from './opened-outputs';

function screenshotStatus(status: ToolStatus, active: boolean, cancelled: boolean) {
  if (status === 'running') {
    if (active) return 'pending';
    if (cancelled) return 'cancelled';
  }
  return status === 'error' ? 'failed' : 'unavailable';
}

export function turnOutputs(
  items: readonly ChatItem[],
  entries: readonly OpenedEntry[],
  summary: FileChangeSummaryItem | null,
  turnId: string,
  segmentId: string,
  active: boolean,
  cancelled = false,
): TurnOutputsItem | undefined {
  const opened = new Map(entries.map(entry => [entry.item.id, entry.output]));
  const outputs: TurnOutput[] = [];
  function collect(item: ChatItem) {
    if ('parentToolCallId' in item && item.parentToolCallId) return;
    if (item.kind === 'tool-group') {
      item.children.forEach(collect);
      return;
    }
    const file = opened.get(item.id);
    const path = file && openedFilePath(file);
    if (file && (!path || !isListedInSummary(summary, path))) {
      outputs.push({ id: `${item.id}:opened`, kind: 'opened', output: file });
    }
    if (!('toolCallId' in item) || !('status' in item)) return;
    const images = 'images' in item ? item.images : undefined;
    const refs = 'imageRefs' in item ? item.imageRefs : undefined;
    const id = (index: number) => `${item.id}:image:${index}`;
    if (images?.length) {
      images.forEach((image, index) => {
        outputs.push(/^image\/[a-z0-9.+-]+$/i.test(image.mimeType)
          ? { id: id(index), kind: 'image', dataUrl: `data:${image.mimeType};base64,${image.data}` }
          : { id: id(index), kind: 'unavailable' });
      });
    } else if (refs?.length) {
      refs.forEach((_, index) => outputs.push({ id: id(index), kind: 'image-ref', itemId: item.id, index }));
    } else if (item.kind === 'mcp-tool-call' && item.server === 'browser_use' && item.tool === 'browser_take_screenshot') {
      outputs.push({ id: id(0), kind: screenshotStatus(item.status, active, cancelled) });
    }
  }
  items.forEach(collect);
  return outputs.length ? { kind: 'turn-outputs', id: `${segmentId}:outputs`, turnId, outputs, active } : undefined;
}
