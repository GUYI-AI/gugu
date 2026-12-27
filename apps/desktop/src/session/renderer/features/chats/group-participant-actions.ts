import type { ScreenBlockContent } from '@renderer/app/screen-layout';
import { screenLayout } from '@renderer/app/screen-layout';
import { auxWindows } from '@renderer/app/aux-windows';
import { raiseWindowOf, returnToScreen, showOnScreen } from '@renderer/app/screen-layout-actions';
import { appState } from '@renderer/lib/stores/app-state-ref';
import { showChatOnly } from './chat-tabs/chat-layouts';
import { groupParticipantPanes } from './group-participant-panes';

/** Commit only once a real workspace exists; nothing navigates away from the group while it is loading. */
export function showGroupParticipant(sourceChatId: string, target: ScreenBlockContent): void {
  appState.history.step(() => {
    const source: ScreenBlockContent = { kind: 'chat', chatId: sourceChatId };
    const sourceId = screenLayout.blockOf(source);
    if (!sourceId) {
      // The group is in a window of its own (no column beside it there): open it in the main window, as its row would.
      if (auxWindows.windowOf(source)) {
        showOnScreen(target);
        window.focus();
      }
      return;
    }
    if (raiseWindowOf(target)) return;
    const previous = groupParticipantPanes.placements.get(sourceChatId);
    if (!previous && !screenLayout.canPlaceAt(target, sourceId)) throw new Error('No room to open this conversation beside the group');
    const blockElement = (id: string | undefined) => id && typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>(`[data-screen-block="${id}"]`) : null;
    const extent = (blockElement(sourceId)?.getBoundingClientRect().width ?? 0)
      + (previous ? blockElement(screenLayout.blockOf(previous.target))?.getBoundingClientRect().width ?? 0 : 0);
    if (!groupParticipantPanes.show(sourceChatId, source, target, extent)) throw new Error('No room to open this conversation beside the group');
    // The group's own tabs and pairs stay as they are; narrower now, the block draws what fits, the chat first.
    showChatOnly(sourceChatId);
    returnToScreen();
  });
}
