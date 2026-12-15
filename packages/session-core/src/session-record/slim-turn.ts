import type { TranscriptItem, TranscriptTurn } from '../acp';

/**
 * A turn as a reader that walks every turn of a session reads it (`SessionTimeline.pages({ slim: true })`: an outline,
 * the deliveries a record shows, the turn an event names): its messages whole, every other item by what names it only
 * (its kind, ids, status), never a tool's output or a thought's text. A long session's turns are mostly what tools
 * returned, and such a reader would otherwise hold each page of it whole on the thread that asked.
 */
export function slimTurn(turn: TranscriptTurn): TranscriptTurn {
  return { ...turn, items: turn.items.map(slimItem) };
}

function slimItem(item: TranscriptItem): TranscriptItem {
  if (item.kind === 'message') return item;
  const named = item as TranscriptItem & { toolCallId?: string; compactionId?: string; status?: string; role?: string; _meta?: unknown };
  const kept: Record<string, unknown> = { kind: item.kind, id: item.id };
  if ('seq' in item) kept.seq = item.seq;
  for (const key of ['toolCallId', 'compactionId', 'status', 'role', '_meta'] as const) if (named[key] !== undefined) kept[key] = named[key];
  if (item.kind === 'tool-group') kept.children = item.children.map(slimItem);
  return kept as unknown as TranscriptItem;
}
