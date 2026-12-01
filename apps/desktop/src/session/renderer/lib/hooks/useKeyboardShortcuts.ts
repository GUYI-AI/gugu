import { COMMANDS, type CommandId } from '@shared/commands';
import { getEffectiveHotkey } from '@shared/effective-hotkey';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { platform } from '@/platform';

export { getEffectiveHotkey };
export type { CommandDef, CommandId } from '@shared/commands';
export { COMMANDS } from '@shared/commands';
export { resolveDefaultHotkey, sharesChordIntentionally } from '@shared/shortcuts';

type ShortcutOverrides = Partial<Record<CommandId, string | null>>;

const noOverrides: ShortcutOverrides = {};

export function isHostCommandId(id: string): id is CommandId {
  return Object.hasOwn(COMMANDS, id);
}

/**
 * The user's shortcut overrides from the settings replica; null while the read is on its way. While null nothing is
 * bound and no shortcut label is drawn — a default chord shown or bound before the user's own binding is known is a
 * fake value. When there is nothing to wait for — no task-page host keeps settings (web, phone shells), or the read
 * failed — the defaults are the binding: otherwise every shortcut would stay dead for good.
 */
export function useShortcutOverrides(): ShortcutOverrides | null {
  const { settings } = useAppSettingsKey('keyboard');
  if (settings.state === 'value') return settings.value.value;
  if (!platform.capabilities.sessionHost || settings.state === 'error') return noOverrides;
  return null;
}
