import { useEffect } from 'react';
import { notify } from '@/lib/notices';
import { isElementVisible } from '@/lib/platform/elementVisibility';
import { replicaAccount, startupAccountId } from '@/lib/replica';
import { takeKeyboardUpdateNotice } from './keyboard-update-notice';
import { screenLayout } from '@renderer/app/screen-layout';
import { deepActiveElement } from '@renderer/features/sidebar/session-navigation-focus';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { keyRevealedTaskPage } from '@renderer/lib/commands/keyboard-dispatcher';
import { searchFromShortcut } from '@renderer/features/global-search/search-session';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { getPortalContainer } from '@renderer/lib/portal-container';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import {
  useParams,
  useWorkspaceSlots,
} from '@renderer/lib/layout/navigation-provider';
import { useShowModal } from '@renderer/lib/modal/modal-provider';

function workspaceRoot(): ParentNode {
  return (getPortalContainer()?.getRootNode() ?? document) as ParentNode;
}

function activeBlock(root: ParentNode): HTMLElement | null {
  const id = screenLayout.focusedBlockId;
  const block = id ? root.querySelector<HTMLElement>(`[data-screen-block="${CSS.escape(id)}"]`) : null;
  return block && isElementVisible(block) ? block : null;
}

function cyclePane(step: number): boolean {
  const root = workspaceRoot();
  const focused = deepActiveElement();
  if (focused?.closest('[role="dialog"], [cmdk-root], [role="menu"]')) return false;
  const sidebar = root.querySelector<HTMLElement>('[data-region="left-sidebar"]');
  const block = activeBlock(root) ?? root.querySelector<HTMLElement>('[data-workspace-content-surface]');
  const firstVisible = (container: ParentNode | null, selector: string) =>
    Array.from(container?.querySelectorAll<HTMLElement>(selector) ?? []).find(el => isElementVisible(el));
  const editorSelector = '[data-testid="prompt-editor"], [data-testid="chat-composer"]';
  const editor = firstVisible(block, editorSelector) ?? firstVisible(root, editorSelector);
  const list = firstVisible(sidebar, '[data-nav-cursor], [role="option"][aria-selected="true"], [data-region="session-nav-focus"]')
    ?? firstVisible(sidebar, '[data-chat-row], [role="option"], button');
  const panes = [list, block, editor].filter((el): el is HTMLElement => !!el && isElementVisible(el));
  if (!panes.length) return false;
  const index = sidebar?.contains(focused) ? panes.indexOf(list!) : editor?.contains(focused)
    ? panes.indexOf(editor) : block?.contains(focused) ? panes.indexOf(block) : -1;
  const dest = panes[index < 0 ? (step > 0 ? 0 : panes.length - 1) : (index + step + panes.length) % panes.length];
  dest.focus();
  return deepActiveElement() === dest;
}

/** The task Mod+Shift+F searches: the one on screen, not one the key brought the task page forward to. */
function taskOnScreen(sessionId: string | undefined): { taskId: string; title: string } | null {
  if (!sessionId || keyRevealedTaskPage()) return null;
  return { taskId: sessionId, title: sessionRegistry.get(sessionId)?.sessions.get(sessionId)?.data.title ?? '' };
}

export function AppKeyboardShortcuts() {
  const showCommandPalette = useShowModal('commandPaletteModal');
  const { settings } = useAppSettingsKey('keyboard');
  const keyboard = settings.state === 'value' && !settings.stale ? settings.value.value : null;
  const account = replicaAccount().id;
  const { translate } = useSessionMessages();
  useEffect(() => {
    if (!takeKeyboardUpdateNotice(account, startupAccountId, keyboard)) return;
    notify({ key: 'keyboard-defaults-update', tier: 'info', title: translate('keyboard.shortcutsUpdated'),
      action: { label: translate('keyboard.cheatSheetTitle'), onClick: () => { commandRegistry.dispatch('app.showKeyboardShortcuts'); } } });
  }, [account, keyboard, translate]);
  const showGlobalSearch = useShowModal('globalSearchModal');
  const { exitZenMode, toggleLeft, toggleZenMode } = useWorkspaceLayoutContext();

  const { currentView } = useWorkspaceSlots();
  const { params: sessionParams } = useParams('session');
  const currentProjectId = currentView === 'session' ? sessionParams.projectId : undefined;
  const currentSessionId = currentView === 'session' ? sessionParams.sessionId : undefined;

  useEffect(() => () => exitZenMode(), [currentProjectId, currentSessionId, currentView, exitZenMode]);

  const openPalette = (initialQuery: string) => showCommandPalette({
    initialQuery,
  });
  useCommandProvider({
    scopeId: 'app',
    getCommands: () => [
      { id: 'app.quickSwitcher', execute: () => openPalette('') },
      { id: 'app.commandPalette', execute: () => openPalette('> ') },
      { id: 'app.searchPanel', execute: () => showGlobalSearch({}) },
      { id: 'app.globalSearch', execute: () => searchFromShortcut(taskOnScreen(currentSessionId)) },
    ],
  });
  useCommandProvider({
    scopeId: 'app',
    getCommands: () => [
      { id: 'app.focusNextPane', execute: () => cyclePane(1) },
      { id: 'app.focusPreviousPane', execute: () => cyclePane(-1) },
      { id: 'app.toggleLeftSidebar', execute: toggleLeft },
      { id: 'app.zenMode', execute: () => toggleZenMode() },
    ],
  }, 'window');
  return null;
}
