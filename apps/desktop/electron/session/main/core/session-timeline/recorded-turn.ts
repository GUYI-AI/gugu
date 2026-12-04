import { indexedTurnCount, prepareSessionIndex } from '../session-index/session-index';
import { indexSource, locateRow, readSessionRow } from './session-rows';
import { entries } from './timeline-entry-cache';

/** Runtime decisions use the authoritative open timeline before falling back to the derived facts. */
export async function sessionHasRecordedTurn(conversationId: string): Promise<boolean> {
  const entry = entries.get(conversationId);
  if (entry && !entry.standIn) return entry.timeline.getSnapshot({ limit: 1 }).turns.length > 0;
  await prepareSessionIndex();
  if (indexedTurnCount(conversationId) > 0) return true;
  const row = readSessionRow(conversationId, { includeArchived: true });
  if (!row) return false;
  const source = indexSource(row, locateRow(row));
  if (!source.locator && !source.journal) return false;
  const { prepareSessionDisplayForIndex } = await import('./record-timeline');
  const display = await prepareSessionDisplayForIndex({ sessionId: conversationId, ...source });
  return (display?.head.turnCount ?? 0) > 0;
}
