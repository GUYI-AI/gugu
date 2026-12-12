import { isImeComposing } from '@/lib/ime';
import { Command } from 'cmdk';
import { useObserver } from 'mobx-react-lite';
import { useState } from 'react';
import type { AppCommand } from '@renderer/lib/commands/types';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { useCommandDocument } from '@renderer/lib/commands/use-command-provider';
import { commandCategoryLabel, commandDescription, commandLabel } from '@renderer/lib/commands/command-copy';
import { getEffectiveHotkey, isHostCommandId, useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { ariaHotkey, Shortcut } from '@renderer/lib/ui/shortcut';
import { COMMAND_CATEGORIES, COMMANDS } from '@shared/commands';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { getCommandIcon } from './command-icons';
import { PALETTE_ITEM_CLASS } from './palette-item-styles';
import { rankPickMatches } from '@/lib/pick/rankMatches';
import { FIELD_INPUT_CLASS, PANEL_CLASS, PanelHints, SearchFieldRow } from '@renderer/features/global-search/search-panel-parts';
import { GoTo } from './go-to';

interface CommandRow {
  command: AppCommand;
  title: string;
  description: string;
  group: string;
  icon: ReturnType<typeof getCommandIcon>;
  hotkey: ReturnType<typeof getEffectiveHotkey>;
}

interface CommandPaletteProps {
  initialQuery?: string;
}

const GROUP_CLASS = '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-foreground/50';

/**
 * The quick switcher (Go to) and the command palette are one box: `>` first is the command palette, anything else goes
 * to a name (@@@search-panel). Typing or deleting the `>` moves between them with the words kept. Each opening starts fresh
 * (ModalRenderer keys it).
 */
export function CommandPaletteModal({ initialQuery = '', onSuccess }: CommandPaletteProps & BaseModalProps) {
  // Picking a row is the box doing its job: close it as done (focus goes where the row leads; see @@@modal-focus-return).
  const done = () => onSuccess(undefined);
  const [mode, setMode] = useState({ commands: initialQuery.startsWith('>'), text: initialQuery });
  return mode.commands
    ? <CommandPalette initialQuery={mode.text} onDone={done} onGoTo={(text) => setMode({ commands: false, text })} />
    : <GoTo initialText={mode.text} onDone={done} onCommands={(text) => setMode({ commands: true, text })} />;
}

function CommandPalette({ initialQuery, onDone, onGoTo }: { initialQuery: string; onDone: () => void; onGoTo: (text: string) => void }) {
  const [query, setQuery] = useState(initialQuery);
  const search = query.slice(1).trim();
  const keyboard = useShortcutOverrides();
  const doc = useCommandDocument();
  const { translate } = useSessionMessages();
  const commandGroups = useObserver(() => {
    const seen = new Set<string>();
    const rows = commandRegistry.commandsFor(doc).flatMap<CommandRow>(command => {
      if (command.enabled === false || seen.has(command.id)) return [];
      seen.add(command.id);
      if (command.hideFromPalette) return [];
      if (!isHostCommandId(command.id)) {
        return command.label ? [{ command, title: command.label, description: command.description ?? '',
          group: translate('palette.commands'), icon: undefined, hotkey: null }] : [];
      }
      const id = command.id;
      const def = COMMANDS[id];
      if (def.hideFromPalette) return [];
      // Providers may supply a state-dependent name such as Pin / Unpin.
      const title = command.label && command.label !== def.label ? command.label : commandLabel(id);
      const description = command.description !== undefined && command.description !== def.description
        ? command.description : commandDescription(id);
      return [{ command, title, description, group: commandCategoryLabel(def.category),
        icon: getCommandIcon(def.iconKey), hotkey: getEffectiveHotkey(id, keyboard) }];
    });
    const ranked = rankPickMatches(rows, search, ({ title, description }) => [title, description]);
    const groups = Map.groupBy(ranked, row => row.group);
    if (search) return groups;
    return new Map([...COMMAND_CATEGORIES.map(commandCategoryLabel), translate('palette.commands')]
      .filter(group => groups.has(group)).map(group => [group, groups.get(group)!]));
  });

  return (
    <Command className={PANEL_CLASS} shouldFilter={false} loop>
      <SearchFieldRow>
        <Command.Input onKeyDown={event => {
          if (isImeComposing(event)) event.stopPropagation();
        }} value={query} onValueChange={(value) => { if (value.startsWith('>')) setQuery(value); else onGoTo(value); }}
          placeholder={translate('palette.commandPlaceholder')} className={FIELD_INPUT_CLASS} autoFocus />
      </SearchFieldRow>
      <Command.List className="min-h-0 flex-1 overflow-y-auto border-t border-foreground/[0.08] p-1">
        <Command.Empty className="py-8 text-center text-sm text-foreground/40">
          {translate('palette.noResults', { query: search })}
        </Command.Empty>
        {[...commandGroups].map(([group, commands]) => (
          <Command.Group key={group} heading={group} className={GROUP_CLASS}>
            {commands.map(({ command, title, icon: Icon, hotkey }) => (
              <Command.Item key={command.id} value={command.id} aria-keyshortcuts={ariaHotkey(hotkey)} className={PALETTE_ITEM_CLASS}
                onSelect={() => { onDone(); command.execute(); }}>
                {Icon && <Icon size={14} className="shrink-0 text-foreground/40" />}
                <span className="flex-1 truncate">{title}</span>
                <Shortcut hotkey={hotkey} variant="keycaps" />
              </Command.Item>
            ))}
          </Command.Group>))}
      </Command.List>
      <PanelHints hints={[{ keys: ['ArrowUp', 'ArrowDown'], label: translate('common.navigate') }, { keys: ['Enter'], label: translate('common.select') }]} />
    </Command>
  );
}
