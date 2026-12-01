import type { ScreenBlockContent } from '@renderer/app/screen-layout';
import { screenLayout } from '@renderer/app/screen-layout';
import { auxWindows } from '@renderer/app/aux-windows';
import { raiseWindowOf, returnToScreen, showOnScreen } from '@renderer/app/screen-layout-actions';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { projectGroupsStore } from '@renderer/features/projects/stores/project-groups-store';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { showChatOnly } from './chat-tabs/chat-layouts';
import { groupParticipantPanes } from './group-participant-panes';

/** The block a chat is on this screen as: its own, or the project whose group it is. Not on screen = undefined. */
function chatBlockOnScreen(chatId: string): ScreenBlockContent | undefined {
  for (const id of screenLayout.order) {
    const content = screenLayout.blocks.get(id);
    if (content?.kind === 'project' && accountProjectsStore.projectOfLocal(content.projectId)?.chatId === chatId) return content;
    if (content?.kind === 'chat' && content.chatId === chatId) return content;
  }
}

function sourceContent(chatId: string): ScreenBlockContent {
  // A shared group may have several project bindings. Its sidebar representative can change while
  // the previous project is still on screen; placement belongs to that visible group, not the row.
  const shown = chatBlockOnScreen(chatId);
  if (shown) return shown;
  const projectId = projectGroupsStore.projectOfChat(chatId);
  return projectId ? { kind: 'project', projectId: sidebarStore.rowProjectIdOf(projectId) } : { kind: 'chat', chatId };
}

/** Commit only once a real workspace exists; nothing navigates away from the group while it is loading. */
export function showGroupParticipant(sourceChatId: string, target: ScreenBlockContent): void {
  const source = sourceContent(sourceChatId);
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
}
