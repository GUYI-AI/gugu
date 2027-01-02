import { SearchGlyph } from '@renderer/lib/ui/search-glyph';
import { IconButton } from '@/components/ui/IconButton';
import { Hint } from '@/components/ui/Tooltip';
import { openGlobalSearch } from '@renderer/features/global-search/search-session';
import { getEffectiveHotkey, useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import { formatHotkeyText } from '@renderer/lib/ui/shortcut-format';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** Opens the existing global search from the desktop sidebar. */
export function SidebarSearchTrigger() {
  const { translate } = useSessionMessages();
  const hotkey = getEffectiveHotkey('app.quickSwitcher', useShortcutOverrides());
  const label = translate('sidebar.searchConversations');
  const shortcut = hotkey ? formatHotkeyText(hotkey) : null;
  return (
    <Hint label={shortcut ? `${label} (${shortcut})` : label} side="bottom">
      <IconButton className="!size-[34px] !rounded-[10px]" aria-label={label}
        data-testid="sidebar-search-trigger" onClick={() => openGlobalSearch()}>
        <SearchGlyph />
      </IconButton>
    </Hint>
  );
}
