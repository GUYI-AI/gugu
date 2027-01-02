import { isImeComposing } from '@/lib/ime';
import { Command } from 'cmdk';
import { useEffect, useRef, useState } from 'react';
import { commandRegistry } from '@renderer/lib/commands/registry';
import type { AppCommand } from '@renderer/lib/commands/types';
import { commandCategoryLabel, commandDescription, commandLabel } from '@renderer/lib/commands/command-copy';
import { getEffectiveHotkey, isHostCommandId, useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { ariaHotkey, Shortcut } from '@renderer/lib/ui/shortcut';
import { COMMAND_CATEGORIES, COMMANDS, type CommandCategory, type CommandId } from '@shared/commands';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { SquareTerminal, type IconComponent } from '@/lib/icons';
import { getCommandIcon } from './command-icons';
import { PALETTE_ITEM_CLASS } from './palette-item-styles';
import { rankPickMatches } from '@/lib/pick/rankMatches';
import { FIELD_INPUT_CLASS, PANEL_CLASS, PanelHints, SearchFieldRow } from '@renderer/features/global-search/search-panel-parts';
import { GoTo } from './go-to';

interface CommandRow {
  command: Omit<AppCommand, 'execute'>;
  title: string;
  description: string;
  group: PaletteGroup;
  icon: IconComponent;
  hotkey: ReturnType<typeof getEffectiveHotkey>;
}

interface CommandPaletteProps {
  doc: Document;
  commands: readonly CommandRow['command'][];
  initialQuery?: string;
}

const GROUP_CLASS = '[&:not(:first-child)]:mt-1 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-foreground/[0.08] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-foreground/55';

// Keep the shortcut settings categories intact. This list groups commands by what they act on.
type PaletteGroup = CommandCategory | 'Agents' | 'Settings' | 'Commands';
const sections: Partial<Record<CommandId, PaletteGroup>> = {
  'app.sessionHistory': 'Agents',
  'app.scheduled': 'Agents',
  'session.rename': 'Agents',
  'session.pinHighlighted': 'Agents',
  'session.archiveHighlighted': 'Agents',
  'app.settings': 'Settings',
  'app.showKeyboardShortcuts': 'Settings',
  'account.openMenu': 'Settings',
  'app.resourceMonitor': 'Diagnostics',
  'chat.rename': 'Current Conversation',
};
const groupOrder: PaletteGroup[] = COMMAND_CATEGORIES.flatMap<PaletteGroup>(category => {
  if (category === 'Current Conversation') return ['Agents', category];
  if (category === 'Diagnostics') return ['Settings', category];
  return [category];
}).concat('Commands');

/**
 * The quick switcher (Go to) and the command palette are one box: `>` first is the command palette, anything else goes
 * to a name (@@@search-panel). Typing or deleting the `>` moves between them with the words kept. Each opening starts fresh
 * (ModalRenderer keys it).
 */
export function CommandPaletteModal({ doc, commands, initialQuery = '', onSuccess }: CommandPaletteProps & BaseModalProps) {
  // The dialog retains its contents through its exit animation. After unmount, resolve the chosen ID
  // against live providers in the original document, outside React's teardown.
  const selected = useRef<AppCommand['id'] | null>(null);
  useEffect(() => () => {
    const id = selected.current;
    if (id) queueMicrotask(() => { if (!doc.defaultView?.closed) commandRegistry.dispatch(id, undefined, doc); });
  }, [doc]);
  // Picking a row is the box doing its job: close it as done (focus goes where the row leads; see @@@modal-focus-return).
  const done = () => onSuccess(undefined);
  const [mode, setMode] = useState({ commands: initialQuery.startsWith('>'), text: initialQuery });
  return mode.commands
    ? <CommandPalette commands={commands} initialQuery={mode.text} onPick={command => { selected.current = command.id; done(); }} onGoTo={(text) => setMode({ commands: false, text })} />
    : <GoTo initialText={mode.text} onDone={done} onCommands={(text) => setMode({ commands: true, text })} />;
}

function CommandPalette({ commands, initialQuery, onPick, onGoTo }: { commands: CommandPaletteProps['commands']; initialQuery: string; onPick: (command: CommandRow['command']) => void; onGoTo: (text: string) => void }) {
  const [query, setQuery] = useState(initialQuery);
  const search = query.slice(1).trim();
  const keyboard = useShortcutOverrides();
  const { translate } = useSessionMessages();
  function heading(group: PaletteGroup) {
    if (group === 'Agents') return translate('palette.tasks');
    if (group === 'Settings') return translate('appSettings.settings');
    if (group === 'Commands') return translate('palette.commands');
    return commandCategoryLabel(group);
  }
  const rows = commands.flatMap<CommandRow>(command => {
    if (command.hideFromPalette) return [];
    if (!isHostCommandId(command.id)) {
      return command.label ? [{ command, title: command.label, description: command.description ?? '',
        group: 'Commands', icon: SquareTerminal, hotkey: null }] : [];
    }
    const id = command.id;
    const def = COMMANDS[id];
    if (def.hideFromPalette) return [];
    // Providers may supply a state-dependent name such as Pin / Unpin.
    const title = command.label && command.label !== def.label ? command.label : commandLabel(id);
    const description = command.description !== undefined && command.description !== def.description
      ? command.description : commandDescription(id);
    return [{ command, title, description, group: sections[id] ?? def.category,
      icon: getCommandIcon(def.iconKey) ?? SquareTerminal, hotkey: getEffectiveHotkey(id, keyboard) }];
  });
  const ranked = rankPickMatches(rows, search, ({ title, description }) => [title, description]);
  // Once there is a query, preserve relevance across categories.
  const groups = search ? undefined : Map.groupBy(ranked, row => row.group);
  const commandGroups = groups ? groupOrder.flatMap(key => {
    const items = groups.get(key);
    return items ? [{ key, title: heading(key), rows: items }] : [];
  }) : [{ key: 'matches', title: undefined, rows: ranked }];

  return (
    <Command className={PANEL_CLASS} shouldFilter={false} loop>
      <SearchFieldRow>
        <div className="relative flex h-full min-w-0 flex-1 items-center">
          {!search && <span aria-hidden className="pointer-events-none absolute start-0 pl-[2ch] text-[length:var(--font-title)] text-foreground/35">{translate('palette.commandPlaceholder')}</span>}
          <Command.Input onKeyDown={event => {
            if (isImeComposing(event)) event.stopPropagation();
          }} value={query} onValueChange={(value) => { if (value.startsWith('>')) setQuery(value); else onGoTo(value); }}
            aria-label={translate('palette.commandPlaceholder')} className={FIELD_INPUT_CLASS} autoFocus />
        </div>
      </SearchFieldRow>
      <Command.List className="min-h-0 flex-1 overflow-y-auto border-t border-foreground/[0.08] px-2 pb-2">
        <Command.Empty className="py-8 text-center text-sm text-foreground/40">
          {translate('palette.noResults', { query: search })}
        </Command.Empty>
        {commandGroups.map(group => (
          <Command.Group key={group.key} heading={group.title} className={GROUP_CLASS}>
            {group.rows.map(({ command, title, icon: Icon, hotkey }) => (
              <Command.Item key={command.id} value={command.id} aria-keyshortcuts={ariaHotkey(hotkey)} className={PALETTE_ITEM_CLASS}
                onSelect={() => onPick(command)}>
                <Icon aria-hidden size={16} className="shrink-0 text-foreground/60" />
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
