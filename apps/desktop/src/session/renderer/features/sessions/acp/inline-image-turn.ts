import { inlineImageParts } from '@gugu/session-ui/react/components';
import type { TurnFile } from '@gugu/session-core/session-record/contract';
import { groupFileLink } from '@gugu/core/shared/ui/guguLink';

/** The chips in the order the turn carries them: the pictures in the words first, in their order, then the rest. */
export function inlineImageOrder(text: string, chipIds: readonly string[]): string[] {
  const placed = inlineImageParts(text).flatMap((part) => 'imageId' in part && chipIds.includes(part.imageId) ? [part.imageId] : []);
  return [...new Set(placed), ...chipIds.filter((id) => !placed.includes(id))];
}

/**
 * The words as the agent and the transcript get them: each picture placed in them names its folder file at its place,
 * `![Image N](gugu-file://<id>)`, N counted in document order as the composer's chip shows it. The transcript draws it
 * above the words, as a chat draws one; the agent reads where the file is from the lines the turn's file carries.
 * A picture the composer no longer holds leaves no trace.
 */
export function inlineImageTurnText(text: string, fileOf: (chipId: string) => TurnFile | undefined, label: string): string {
  let n = 0;
  return inlineImageParts(text).map((part) => {
    if ('text' in part) return part.text;
    const file = fileOf(part.imageId);
    return file ? `![${label} ${++n}](${groupFileLink(file.itemId)})` : '';
  }).join('');
}
