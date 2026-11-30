import { isImeComposing } from '@/lib/ime';
import { Command } from 'cmdk';
import { FolderOpen, MessageSquare, Search } from '@/lib/icons';
import { useObserver } from 'mobx-react-lite';
import { useRef, useState } from 'react';
import { getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import type { AppCommand } from '@renderer/lib/commands/types';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { commandCategoryLabel, commandDescription, commandLabel } from '@renderer/lib/commands/command-copy';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { getEffectiveHotkey, isHostCommandId, useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import { rpc } from '@renderer/lib/ipc';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { ariaHotkey, Shortcut } from '@renderer/lib/ui/shortcut';
import { COMMAND_CATEGORIES, COMMANDS } from '@shared/commands';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { getCommandIcon } from './command-icons';
import { PALETTE_ITEM_CLASS } from './palette-item-styles';
import { PaletteProjectsGroup } from './palette-projects-group';
import { PaletteChatGroups } from './palette-chats';
import { openGlobalSearch } from '@renderer/features/global-search/search-session';
import { PaletteSessionItem } from './palette-session-item';
import { rankPaletteMatches } from './palette-rank';
import { followLink } from '@/lib/guguLinks';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { isAssistantSession } from '@renderer/features/assistant/assistant-lineage';
import { paletteTasks } from './palette-tasks';
import { recentTaskIds } from './recent-tasks';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { refreshFailure, replica, useReplica, retryOf, valueOf } from '@/lib/replica';
import { Unknown } from '@/components/ui/Unknown';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import type { SearchItem } from '@shared/core/search';

const commandPaletteSearch = replica({
  name: 'commandPaletteSearch',
  scope: 'device',
  read: (_owner, query: string): Promise<SearchItem[]> => rpc.search.commandPalette({ query }),
  fresh: 5_000,
  keep: 5_000,
});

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

/** The quick switcher and command palette differ only in their initial input; the prefix is the mode's only state. Each opening starts fresh (ModalRenderer keys it). */
export function CommandPaletteModal({ initialQuery = '', onSuccess }: CommandPaletteProps & BaseModalProps) {
  // Picking a row is the palette doing its job: close it as done (focus goes where the row leads; see @@@modal-focus-return).
  const done = () => onSuccess(undefined);
  // A pick with Ctrl/Cmd held (click or Enter) opens beside, as everywhere (cmdk's onSelect carries no event).
  const besideRef = useRef(false);
  const beside = () => besideRef.current;
  const notePick = (event: { metaKey: boolean; ctrlKey: boolean }) => { besideRef.current = event.metaKey || event.ctrlKey; };
  const [query, setQuery] = useState(initialQuery);
  const commandsMode = query.startsWith('>');
  const search = commandsMode ? query.slice(1).trim() : query.trim();
  const debouncedQuery = useDebounce(search, 100);
  const { navigate } = useNavigate();
  const keyboard = useShortcutOverrides();
  const { translate } = useSessionMessages();
  const reading = useReplica(commandPaletteSearch, commandsMode ? null : [debouncedQuery], { keepPrevious: true });
  // Words typed but not settled into a read yet are as unknown as a read on its way: ❌ "no results" in between.
  const settled = debouncedQuery === search;
  // The last completed reading stays shown (.gg-stale), including zero rows, while the next words' are on their way.
  const results = valueOf(reading) ?? null;
  const stale = results !== null && (!settled || (reading.state === 'value' && !!reading.previous));
  const current = stale ? null : results;
  // Only retained read rows are stale; live chats and the current words' search link are independent.
  const readingGroupClass = stale ? `${GROUP_CLASS} gg-stale` : GROUP_CLASS;
  // A failed read, or a refresh failing over results still drawn: said above them with a retry.
  const failed = settled ? refreshFailure(reading) : null;
  const commandGroups = useObserver(() => {
    const seen = new Set<string>();
    const rows = commandRegistry.activeCommands.flatMap<CommandRow>(command => {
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
    const ranked = rankPaletteMatches(rows, search, ({ title, description }) => [title, description]);
    const groups = Map.groupBy(ranked, row => row.group);
    if (search) return groups;
    return new Map([...COMMAND_CATEGORIES.map(commandCategoryLabel), translate('palette.commands')]
      .filter(group => groups.has(group)).map(group => [group, groups.get(group)!]));
  });
  // 本机索引负责召回(短查询的 LIKE 没有分数);排序与 @ 选人同一套,同分保留索引给的顺序。
  const ranked = results ? rankPaletteMatches(results, search, (item) => [item.title], { recallOnly: true }) : null;
  const tasks = useObserver(() => {
    if (!results) return null;
    const recent = commandsMode || search ? [] : recentTaskIds();
    // Recall opened local tasks beyond the search RPC's newest ten, from existing task rows only.
    const remembered = recent.flatMap(id => {
      const data = sessionRegistry.get(id)?.sessions.get(id)?.data;
      return data && !data.archivedAt && !data.automationRunId && !machineRegistry.machineOf(data.projectId)
        ? [{ kind: 'session' as const, id, projectId: data.projectId, title: data.title, subtitle: '', score: 0, lastInteractedAt: data.lastInteractedAt }] : [];
    });
    return paletteTasks([...results, ...remembered].filter(item => {
      const binding = sessionAgentBindings.bindingFor(item.id);
      return !isAssistantSession({ agent: binding ? { userId: binding.agentUserId } : null }, sidebarStore.assistantAgentId);
    }), remoteHostsStore.allListedSessions().map(item => ({
      ...item, deviceLabel: remoteHostsStore.device(item.deviceId)!.label,
    })), search, sidebarStore.assistantAgentId, recent);
  });
  const projects = ranked ? ranked.filter((item) => item.kind === 'project') : null;

  return (
    <Command className="flex flex-col overflow-hidden" shouldFilter={false} loop
      onPointerDownCapture={notePick} onKeyDownCapture={(event) => { if (event.key === 'Enter') notePick(event); }}>
      <div className="border-b border-foreground/10 bg-[var(--em-surface-input)] px-1">
        <Command.Input onKeyDown={event => {
          if (isImeComposing(event)) event.stopPropagation();
        }} value={query} onValueChange={setQuery}
          placeholder={commandsMode ? translate('palette.commandPlaceholder') : translate('palette.switchPlaceholder')}
          className="w-full bg-transparent px-3 py-3 text-sm outline-none placeholder:text-foreground/40" autoFocus />
      </div>
      <Command.List data-stale={stale || undefined} aria-busy={stale || undefined}
        className="max-h-96 overflow-y-auto p-1">
        {(commandsMode || current) && (
          <Command.Empty className="py-8 text-center text-sm text-foreground/40">
            {translate('palette.noResults', { query: search })}
          </Command.Empty>
        )}
        {commandsMode ? (
          [...commandGroups].map(([group, commands]) => (
          <Command.Group key={group} heading={group} className={GROUP_CLASS}>
            {commands.map(({ command, title, icon: Icon, hotkey }) => (
              <Command.Item key={command.id} value={command.id} aria-keyshortcuts={ariaHotkey(hotkey)} className={PALETTE_ITEM_CLASS}
                onSelect={() => { done(); command.execute(); }}>
                {Icon && <Icon size={14} className="shrink-0 text-foreground/40" />}
                <span className="flex-1 truncate">{title}</span>
                <Shortcut hotkey={hotkey} variant="keycaps" />
              </Command.Item>
            ))}
          </Command.Group>))
        ) : (
          <>
            {failed && <ReadFailedLine className="p-2" message={translate('palette.searchFailed')} onRetry={retryOf(reading)} />}
            {!tasks && !failed && (
              <div data-testid="palette-search-pending" className="p-0">
                {[0, 1, 2].map((row) => <div key={row} className={PALETTE_ITEM_CLASS}><Unknown className="w-48" /></div>)}
              </div>
            )}
            {tasks && tasks.length > 0 && (
              <Command.Group heading={translate(search ? 'palette.tasks' : 'palette.recentTasks')} className={readingGroupClass}>
                {tasks.map((item) => {
                  const open = () => { if (item.projectId) { done(); followLink({ kind: 'session', sessionId: item.id, projectId: item.projectId, ...(beside() ? { beside: true as const } : {}) }); } };
                  const store = !item.deviceId && item.projectId ? getSessionPageStore(item.projectId, item.id) : undefined;
                  return store ? <PaletteSessionItem key={item.id} value={`task:${item.id}`} sessionPageStore={store} onSelect={open} /> : (
                    <Command.Item key={item.id} value={`task:${item.id}`} onSelect={open} className={PALETTE_ITEM_CLASS}>
                      <MessageSquare size={14} /><span className="flex-1 truncate">{item.title}</span>
                      {item.deviceId && <span className="shrink-0 text-xs text-foreground/40">{item.deviceLabel}</span>}
                    </Command.Item>
                  );
                })}
              </Command.Group>
            )}
            {search ? projects && projects.length > 0 && (
              <Command.Group heading={translate('palette.projects')} className={readingGroupClass}>
                {projects.map((item) => (
                  <Command.Item key={item.id} value={`project:${item.id}`} className={PALETTE_ITEM_CLASS}
                    onSelect={() => { done(); navigate('project', { projectId: item.id }); }}>
                    <FolderOpen size={14} /><span className="flex-1 truncate">{item.title}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            ) : <PaletteProjectsGroup currentProjectId={undefined} limit={5} onDone={done} navigate={navigate} />}
            <PaletteChatGroups query={search} groupClassName={GROUP_CLASS} onDone={done} beside={beside} />
            {/* Switching is by name only; what was said is the search panel's: the last row hands the words over. */}
            {search && (
              <Command.Item value="search-messages" className={PALETTE_ITEM_CLASS} onSelect={() => { done(); openGlobalSearch({ text: search }); }}>
                <Search size={14} className="shrink-0 text-foreground/40" />
                <span className="flex-1 truncate">{translate('palette.searchMessages', { query: search })}</span>
              </Command.Item>
            )}
          </>
        )}
      </Command.List>
      <div className="flex items-center gap-4 border-t border-foreground/10 px-3 py-2 text-xs text-foreground/40">
        <span><Shortcut hotkey="ArrowUp" variant="keycaps" /><Shortcut hotkey="ArrowDown" variant="keycaps" /> {translate('common.navigate')}</span>
        <span><Shortcut hotkey="Enter" variant="keycaps" /> {translate('common.select')}</span>
        <span className="ml-auto">{translate('palette.prefixHint')}</span>
      </div>
    </Command>
  );
}
