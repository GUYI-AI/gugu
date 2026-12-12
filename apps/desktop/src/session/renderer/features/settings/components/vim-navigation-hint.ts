import type { Hotkey } from '@tanstack/react-hotkeys';
import { effectiveAliases, getEffectiveHotkey, type ShortcutOverrides } from '@shared/effective-hotkey';
import type { CommandId } from '@shared/commands';
import { formatHotkeyText } from '@renderer/lib/ui/shortcut-format';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';

/** Both help surfaces show what will work when enabled, including reassigned and cleared keys. */
export function vimNavigationHint(keyboard: ShortcutOverrides, translate: SessionTranslate) {
  const enabled = keyboard.vimNavigation ? keyboard : { ...keyboard, vimNavigation: true };
  const keys = (id: CommandId) => {
    const chords = [getEffectiveHotkey(id, enabled), ...effectiveAliases(id, enabled)];
    const labels = chords.flatMap(key => typeof key === 'string' ? [formatHotkeyText(key as Hotkey)] : []);
    return [...new Set(labels)].join(' / ') || translate('keyboard.unassignedValue');
  };
  return {
    directions: translate('keyboard.help.regions', { next: keys('app.focusNextPane'), previous: keys('app.focusPreviousPane') }),
    composer: keys('session.focusComposer'),
  };
}
