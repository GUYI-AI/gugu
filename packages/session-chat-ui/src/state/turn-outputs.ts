import { toolCallName } from '@gugu/session-core/acp/client';
import type { ChatItem, FileChangeSummaryItem, ToolStatus, TurnOutput, TurnOutputsItem } from '../model';
import { isListedInSummary } from './file-change-summary';
import { openedFilePath, openedOutputLook, type OpenedEntry } from './opened-outputs';
import { transcriptionOutputs } from './transcription-output';
import { videoOutput } from './video-output';

// In a turn still running, a picture not shown yet is on its way, even once its tool has finished: its record has
// not written it yet.
function imageOutputStatus(status: ToolStatus, active: boolean, cancelled: boolean) {
  if (status === 'error') return 'failed';
  if (active) return 'pending';
  return status === 'running' && cancelled ? 'cancelled' : 'unavailable';
}

/**
 * The Edited card of a turn, or null where it would only name again what the output cards show: every file in it was made
 * in this turn and has a card with its first screen. One edited file, or one without such a card, and it lists them all.
 */
export function editsBeyondCards(summary: FileChangeSummaryItem | null, entries: readonly OpenedEntry[]): FileChangeSummaryItem | null {
  const made = (file: FileChangeSummaryItem['files'][number]) => file.diffs[0]?.patches.some(patch => patch.changes.some(change => change.path === file.path && change.operation === 'add'));
  return summary?.files.every(file => made(file) && entries.some(({ output }) => {
    const path = openedFilePath(output);
    return path && openedOutputLook(output).firstScreen && isListedInSummary({ ...summary, files: [file] }, path);
  })) ? null : summary;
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
    // The Edited card shows what changed in a page the agent wrote; its card here shows the page.
    if (file && (!path || openedOutputLook(file).firstScreen || !isListedInSummary(summary, path))) {
      outputs.push({ id: `${item.id}:opened`, kind: 'opened', output: file });
    }
    if (!('toolCallId' in item)) return;
    outputs.push(...transcriptionOutputs(item, active, cancelled));
    const video = videoOutput(item, active, cancelled);
    if (video) outputs.push(video);
    const generated = toolCallName(item) === 'image_gen.imagegen';
    const screenshot = item.kind === 'mcp-tool-call' && item.server === 'browser_use' && item.tool === 'browser_take_screenshot';
    // Inspection images belong to the tool row. Only declared output tools get tiles.
    if (!generated && !screenshot) return;
    const { images, imageRefs: refs } = item;
    const origin = generated ? { generated: true as const, startedAt: item.at, completedAt: item.completedAt } : {};
    const slot = (index: number) => ({ id: `${item.id}:image:${index}`, ...origin });
    if (images?.length) {
      images.forEach((image, index) => {
        outputs.push(/^image\/[a-z0-9.+-]+$/i.test(image.mimeType)
          ? { ...slot(index), kind: 'image', dataUrl: `data:${image.mimeType};base64,${image.data}` }
          : { ...slot(index), kind: 'unavailable' });
      });
    } else if (refs?.length) {
      refs.forEach((_, index) => outputs.push({ ...slot(index), kind: 'image-ref', itemId: item.id, index }));
    } else {
      outputs.push({ ...slot(0), kind: imageOutputStatus(item.status, active, cancelled) });
    }
  }
  items.forEach(collect);
  return outputs.length ? { kind: 'turn-outputs', id: `${segmentId}:outputs`, turnId, outputs, active } : undefined;
}
