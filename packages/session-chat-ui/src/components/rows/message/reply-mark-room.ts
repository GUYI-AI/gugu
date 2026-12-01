import type { Block, HtmlBlock } from '@session-chat/core/markdown/document';

/** The reply mark a bubble draws in its bottom-right corner (`conversationReferenceInBubble`): its box, as in the header. */
export const REPLY_MARK_SIZE = 18;
/** What the last line keeps free for it: the mark and the gap before it. */
export const REPLY_MARK_ROOM = REPLY_MARK_SIZE + 8;

const withRoom = new WeakMap<HtmlBlock, HtmlBlock>();

/**
 * A bubble's blocks with room for its reply mark, the way a chat bubble keeps room for its time: at the end of the last
 * line when the bubble ends in text (`HtmlBlock.tailRoom`), else one more line (`extra`). The row's measure and the card
 * paint call this one function, so the reserved height and the painted one agree. The block keeps its identity across
 * calls, so a mounted block is not rebuilt.
 */
export function replyMarkBlocks(blocks: Block[], inBubble: boolean | undefined): { blocks: Block[]; extra: number } {
  if (!inBubble) return { blocks, extra: 0 };
  const last = blocks.at(-1);
  if (last?.kind !== 'html') return { blocks, extra: REPLY_MARK_SIZE };
  let roomy = withRoom.get(last);
  if (!roomy) withRoom.set(last, roomy = { ...last, tailRoom: REPLY_MARK_ROOM });
  return { blocks: [...blocks.slice(0, -1), roomy], extra: 0 };
}
