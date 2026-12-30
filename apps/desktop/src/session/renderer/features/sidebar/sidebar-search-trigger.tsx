import { SearchGlyph } from '@renderer/lib/ui/search-glyph';
import { IconButton } from '@/components/ui/IconButton';
import { Hint } from '@/components/ui/Tooltip';
import { openGlobalSearch } from '@renderer/features/global-search/search-session';
import { getEffectiveHotkey, useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import { formatHotkeyText } from '@renderer/lib/ui/shortcut-format';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { innerSidebarChat } from './inner-sidebar-anchor';

/**
 * The sidebar searches names everywhere. Only the content results inherit the open group's scope.
 * #2548 ⑦ 开着一个群(内层栏挂在群上,连同从它里面点开的智能体)时先搜这个群:带一枚可删的 in: 条件(同群里 ⌘F 那一条),
 * 面板自己会说别处还有几条。项目 ❌:in: 条件会把任务里说过的话一起关掉,而项目里找的多半正是那些。
 */
function searchScope(): { chips: [{ kind: 'in'; chatId: string; contentOnly: true }] } | undefined {
  const anchor = innerSidebarChat.get();
  return anchor?.kind === 'group' ? { chips: [{ kind: 'in', chatId: anchor.chatId, contentOnly: true }] } : undefined;
}

/** Opens the existing global search from the desktop sidebar. */
export function SidebarSearchTrigger() {
  const { translate } = useSessionMessages();
  const hotkey = getEffectiveHotkey('app.globalSearch', useShortcutOverrides());
  const label = translate('sidebar.searchConversations');
  const shortcut = hotkey ? formatHotkeyText(hotkey) : null;
  return (
    <Hint label={shortcut ? `${label} (${shortcut})` : label} side="bottom">
      <IconButton className="!size-[34px] !rounded-[10px]" aria-label={label}
        data-testid="sidebar-search-trigger" onClick={() => openGlobalSearch(searchScope())}>
        <SearchGlyph />
      </IconButton>
    </Hint>
  );
}
