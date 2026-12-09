import { READ_TO_TURNS } from '@gugu/session-core/session-record/contract';
import type { TranscriptTurn } from '@gugu/session-chat-ui';

/** Allow up to three ordinary pages. A full host-targeted response spends the turn budget in one read. */
const MAX_HISTORY_SEEK_PAGES = 3;

export async function seekOlderHistory(canRead: () => boolean, readPage: () => Promise<readonly TranscriptTurn[]>,
  found: (page: readonly TranscriptTurn[]) => boolean): Promise<boolean> {
  let turnsLeft = READ_TO_TURNS;
  for (let pages = 0; pages < MAX_HISTORY_SEEK_PAGES && turnsLeft > 0 && canRead(); pages++) {
    const page = await readPage();
    if (found(page)) return true;
    if (!page.length) break;
    turnsLeft -= page.length;
  }
  return false;
}
