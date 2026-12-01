import { contentKey, screenLayout, type ScreenBlockContent } from '@renderer/app/screen-layout';
import { auxWindows } from '@renderer/app/aux-windows';
import { returnToScreen } from '@renderer/app/screen-layout-actions';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { projectGroupsStore } from '@renderer/features/projects/stores/project-groups-store';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';

/** The block a chat is on this screen as: its own, or the project whose group it is. Not on screen = undefined. */
export function chatBlockOnScreen(chatId: string): ScreenBlockContent | undefined {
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

/**
 * A member opened from inside a group (a sender's name, an agent's file): it takes the group's screen, the way an agent's
 * row in the group's inner column does, and the screen stays the group's (screen-layout `entry`). Only a ⌘/Ctrl-click
 * puts something beside. Called once a real workspace exists; nothing navigates away from the group while it loads.
 */
export function showGroupParticipant(sourceChatId: string, target: ScreenBlockContent): void {
  const windowed = target.kind === 'session' ? auxWindows.windowOfSession(target.sessionId) : undefined;
  if (windowed) {
    windowed.handle?.focus();
    return;
  }
  screenLayout.openUnder(contentKey(sourceContent(sourceChatId)), () => screenLayout.show(target));
  returnToScreen();
}
