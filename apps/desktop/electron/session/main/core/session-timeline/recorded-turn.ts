import { indexedTurnCount, indexFoldedRecord, prepareSessionIndex } from '../session-index/session-index';
import { foldedIndexSources } from './record-timeline';
import { indexSource, locateRow, readSessionRow } from './session-rows';
import { entries } from './timeline-entry-cache';

/**
 * A turn the open timeline shows is enough. One it does not show yet may still be in the record, which it reads on a
 * clock: only the record, folded now, says there is none. A record that is nowhere holds no turn; one that cannot be
 * read throws.
 */
export async function sessionHasRecordedTurn(conversationId: string): Promise<boolean> {
  const entry = entries.get(conversationId);
  if (entry && !entry.standIn && (await entry.timeline.getSnapshot({ limit: 1 })).turns.length > 0) return true;
  await prepareSessionIndex();
  if (indexedTurnCount(conversationId) > 0) return true;
  const row = readSessionRow(conversationId, { includeArchived: true });
  if (!row) return false;
  const location = locateRow(row);
  const source = indexSource(row, location);
  if (!source.locator && !source.journal) return false;
  // Indexed as the fold process folds it, as every index read is: the index reads no source itself.
  try {
    await indexFoldedRecord(conversationId, foldedIndexSources(row, location));
  } catch (error) {
    // The name is what comes through the fold and index processes.
    if ((error as Error).name !== 'SessionRecordNotFoundError') throw error;
  }
  return indexedTurnCount(conversationId) > 0;
}
