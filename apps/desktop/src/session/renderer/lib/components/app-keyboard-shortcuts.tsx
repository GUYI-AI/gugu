import { useEffect } from 'react';
import { notify } from '@/lib/notices';
import { replicaAccount, startupAccountId } from '@/lib/replica';
import { takeKeyboardUpdateNotice } from './keyboard-update-notice';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { focusComposer, KeyboardRegionEdge, moveRegion } from '@renderer/app/keyboard-regions';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { keyRevealedTaskPage } from '@renderer/lib/commands/keyboard-dispatcher';
import { searchFromShortcut } from '@renderer/features/global-search/search-session';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import {
  useParams,
  useWorkspaceSlots,
} from '@renderer/lib/layout/navigation-provider';
import { useShowModal } from '@renderer/lib/modal/modal-provider';

/** The task Mod+Shift+F searches: the one on screen, not one the key brought the task page forward to. */
function taskOnScreen(sessionId: string | undefined): { taskId: string; title: string } | null {
  if (!sessionId || keyRevealedTaskPage()) return null;
  return { taskId: sessionId, title: sessionRegistry.get(sessionId)?.sessions.get(sessionId)?.data.title ?? '' };
}

export function AppKeyboardShortcuts() {
  const showCommandPalette = useShowModal('commandPaletteModal');
  const { settings } = useAppSettingsKey('keyboard');
  const settingsRead = settings.state === 'value' && !settings.stale;
  const vim = settings.state === 'value' && settings.value.value.vimNavigation === true;
  const account = replicaAccount().id;
  const { translate } = useSessionMessages();
  useEffect(() => {
    if (!takeKeyboardUpdateNotice(account, startupAccountId, settingsRead)) return;
    notify({ key: 'keyboard-regions-update', tier: 'info', title: translate('keyboard.shortcutsUpdated'),
      action: { label: translate('keyboard.cheatSheetTitle'), onClick: () => { commandRegistry.dispatch('app.showKeyboardShortcuts'); } } });
  }, [account, settingsRead, translate]);
  const showGlobalSearch = useShowModal('globalSearchModal');
  const { toggleLeft } = useWorkspaceLayoutContext();
  const { currentView } = useWorkspaceSlots();
  const { params: sessionParams } = useParams('session');
  const currentSessionId = currentView === 'session' ? sessionParams.sessionId : undefined;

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
      { id: 'app.toggleLeftSidebar', execute: toggleLeft },
    ],
  }, 'window');
  // In every window, over every page: with no region or message box on the screen they do nothing.
  useCommandProvider({
    scopeId: 'app',
    surface: 'shell',
    getCommands: () => !vim ? [] : [
      { id: 'app.focusNextPane', execute: () => moveRegion(1) },
      { id: 'app.focusPreviousPane', execute: () => moveRegion(-1) },
      { id: 'session.focusComposer', execute: () => focusComposer() },
    ],
  });
  return vim ? <KeyboardRegionEdge /> : null;
}
