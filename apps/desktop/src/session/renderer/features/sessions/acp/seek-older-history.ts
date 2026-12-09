import type { TranscriptTurn } from '@gugu/session-chat-ui';

/** An automatic seek may request three older pages. Scrolling to the top can always request another page. */
const MAX_HISTORY_SEEK_PAGES = 3;

export async function seekOlderHistory(canRead: () => boolean, readPage: () => Promise<readonly TranscriptTurn[]>,
  found: (page: readonly TranscriptTurn[]) => boolean): Promise<boolean> {
  for (let pages = 0; pages < MAX_HISTORY_SEEK_PAGES && canRead(); pages++) {
    const page = await readPage();
    if (found(page)) return true;
    if (!page.length) break;
  }
  return false;
}
