import { IdentityDetailSlot } from '@/components/IdentityDetailSlot';
import { observer } from 'mobx-react-lite';
import { useShownAgentName } from '@/hooks/useShownAgentName';
import { useRowContextMenu } from '@/hooks/useRowContextMenu';
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList';
import { MenuTableItems } from '@/components/MenuTableItems';
import { Menu } from '@/components/ui/Menu';
import { SessionAvatar } from '@/components/session-watch/StatusGlyph';
import { sessionMenu, type SessionMenuAction } from '@renderer/lib/session-menu';
import { copySessionId } from '@renderer/features/sessions/copy-session-id';
import { requestArchiveSession } from '@renderer/features/sessions/archive-session-flow';
import { openInWindow } from '@renderer/app/screen-layout-actions';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { appState, sidebarStore } from '@renderer/lib/stores/app-state';
import { innerSidebarChat } from './inner-sidebar-anchor';
import { OneListRow } from './project-row-parts';
import { openSidebarSession } from './sidebar-session-item';
import { setPinnedToSidebar } from './sidebar-pin-actions';
import { archiveListedSession } from '@renderer/features/sessions/listed-session-actions';

/**
 * #2548 a top-level task outside every project whose session has no 咕咕 identity (sidebarStore.tasksWithoutAgent): no
 * agent conversation stands for it, so it is drawn as the conversation row it would be (OneListRow) wearing the session's
 * own avatar and status, with its title and when it was last used. A click opens the task as its sidebar row always did;
 * ⌘ click beside.
 * Right click = the session menu (session/renderer/lib/session-menu.ts, entry 'one-list-task'): the same
 * rename / archive / copy id, through the same flows, as the task's sidebar row.
 */
/**
 * Lit when it is the open session, unless the inner column is attached to a group / project: then that row alone is lit
 * (left-sidebar's focusedChatId), even when this task was opened from the column. Read where it is drawn and walked (⌘↑/⌘↓).
 */
export function oneListSessionLit(sessionId: string): boolean {
  const { currentViewId, viewParamsStore } = appState.navigation;
  return currentViewId === 'session' && (viewParamsStore.session as { sessionId?: string } | undefined)?.sessionId === sessionId && innerSidebarChat.get() === null;
}

export const OneListSessionRow = observer(function OneListSessionRow({ projectId, sessionId, agentId }: { projectId: string; sessionId: string; agentId?: string }) {
  const entry = sidebarStore.placement.nodeById.get(sessionId)?.item;
  const name = useShownAgentName({ name: entry?.title ?? '', createdAt: entry?.createdAt });
  const menu = useRowContextMenu();
  if (!entry) return null;
  return (
    <div onContextMenu={menu.onContextMenu}>
      <OneListRow
        leading={<SessionAvatar agentId={agentId} sessionId={sessionId} presentation={entry.presentation ?? null} size={ONE_LIST_AVATAR_PX} />}
        name={<>{name}<IdentityDetailSlot id={agentId} placement="list" /></>}
        preview=""
        selected={oneListSessionLit(sessionId)}
        onOpen={(beside) => openSidebarSession(projectId, sessionId, beside)}
        data-task-row={sessionId}
      />
      {menu.menuPos ? <OneListSessionMenu projectId={projectId} sessionId={sessionId} agentId={agentId} at={menu.menuPos} onClose={menu.closeMenu} /> : null}
    </div>
  );
});

/** The session menu of a row that no agent conversation stands for: this one, and a just-created agent's in the chat list (SidebarTask). */
export const OneListSessionMenu = observer(function OneListSessionMenu({ projectId, sessionId, agentId, at, onClose }: {
  projectId: string; sessionId: string; agentId?: string; at: { x: number; y: number }; onClose: () => void;
}) {
  const run: Partial<Record<SessionMenuAction, () => void>> = {
    rename: () => commandRegistry.dispatch('session.rename', { projectId, sessionId }),
    archive: () => archiveListedSession(projectId, sessionId, () => requestArchiveSession({ sessionId })),
    'copy-id': () => void copySessionId(sessionId),
    'open-window': () => openInWindow({ kind: 'session', projectId, sessionId }),
    ...(agentId ? { 'sidebar-pin': () => setPinnedToSidebar(projectId, sessionId, false) } : {}),
  };
  return (
    <Menu x={at.x} y={at.y} onClose={onClose}>
      <MenuTableItems
        items={sessionMenu('one-list-task', { pinned: sidebarStore.placement.nodeById.get(sessionId)?.item.isPinned ?? false, sidebarPin: agentId ? 'unpin' : null, canOpenWindow: true }, new Set(Object.keys(run) as SessionMenuAction[]))}
        onAction={(id) => { onClose(); run[id]!(); }}
        testIdPrefix="one-list-task-menu"
      />
    </Menu>
  );
});
