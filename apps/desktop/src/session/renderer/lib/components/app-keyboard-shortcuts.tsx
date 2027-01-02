import { useEffect } from 'react';
import { notify } from '@/lib/notices';
import { replicaAccount, startupAccountId } from '@/lib/replica';
import { takeKeyboardUpdateNotice } from './keyboard-update-notice';
import { useViewStateHeld } from '@/lib/viewStateTable';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { focusComposer, KeyboardRegionEdge, moveRegion, navigationBlocked } from '@renderer/app/keyboard-regions';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { keyRevealedTaskPage } from '@renderer/lib/commands/keyboard-dispatcher';
import { openGlobalSearch, searchFromShortcut } from '@renderer/features/global-search/search-session';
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
  const toldRead = useViewStateHeld(account);
  const { translate } = useSessionMessages();
  useEffect(() => {
    if (!takeKeyboardUpdateNotice(account, startupAccountId, settingsRead)) return;
    notify({ key: 'keyboard-regions-update', tier: 'info', title: translate('keyboard.shortcutsUpdated'),
      action: { label: translate('keyboard.cheatSheetTitle'), onClick: () => { commandRegistry.dispatch('app.showKeyboardShortcuts'); } } });
  }, [account, toldRead, settingsRead, translate]);
  const showGlobalSearch = useShowModal('globalSearchModal');
  const { toggleLeft } = useWorkspaceLayoutContext();
  const { currentView } = useWorkspaceSlots();
  const { params: sessionParams } = useParams('session');
  const currentSessionId = currentView === 'session' ? sessionParams.sessionId : undefined;

  // Resolve against the invoking surface before the palette becomes the focused modal.
  const openPalette = (doc: Document, initialQuery: string) => showCommandPalette({
    initialQuery, ...commandRegistry.palette(doc),
  });
  useCommandProvider({
    scopeId: 'app',
    getCommands: (doc = document) => [
      { id: 'app.quickSwitcher', execute: () => openGlobalSearch() },
      { id: 'app.commandPalette', execute: () => openPalette(doc, '> ') },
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
  // A menu or modal owns its own focus. Otherwise these keys stay bound even when no destination exists.
  useCommandProvider({
    scopeId: 'app',
    surface: 'shell',
    getCommands: (doc = document) => !vim || navigationBlocked(doc) ? [] : [
      { id: 'app.focusNextPane', execute: () => moveRegion(1, doc) },
      { id: 'app.focusPreviousPane', execute: () => moveRegion(-1, doc) },
      { id: 'session.focusComposer', execute: () => { focusComposer(doc); } },
    ],
  });
  return vim ? <KeyboardRegionEdge /> : null;
}
