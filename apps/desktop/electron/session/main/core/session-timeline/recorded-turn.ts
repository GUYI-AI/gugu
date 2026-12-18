import { indexedTurnCount, indexFoldedRecord, prepareSessionIndex } from '../session-index/session-index';
import { foldedIndexSources } from './record-timeline';
import { indexSource, locateRow, readSessionRow } from './session-rows';
import { entries } from './timeline-entry-cache';

/** Runtime decisions use the authoritative open timeline before falling back to the derived facts. */
export async function sessionHasRecordedTurn(conversationId: string): Promise<boolean> {
  const entry = entries.get(conversationId);
  if (entry && !entry.standIn) return (await entry.timeline.getSnapshot({ limit: 1 })).turns.length > 0;
  await prepareSessionIndex();
  if (indexedTurnCount(conversationId) > 0) return true;
  const row = readSessionRow(conversationId, { includeArchived: true });
  if (!row) return false;
  const location = locateRow(row);
  const source = indexSource(row, location);
  if (!source.locator && !source.journal) return false;
  // Indexed as the fold process folds it, as every index read is: the index reads no source itself.
  await indexFoldedRecord(conversationId, foldedIndexSources(row, location));
  return indexedTurnCount(conversationId) > 0;
}
