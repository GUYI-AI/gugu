import { useObserver } from 'mobx-react-lite';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { followLink } from '@/lib/guguLinks';
import { isImeComposing } from '@/lib/ime';
import { refreshFailure, replica, retryOf, useReplica, valueOf } from '@/lib/replica';
import { SectionLabel } from '@/components/ui/SectionLabel';
import { Unknown } from '@/components/ui/Unknown';
import { Search } from '@/lib/icons';
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList';
import type { SearchItem } from '@shared/core/search';
import { isRetiredAssistantSession } from '@gugu/core/shared/retiredAssistant';
import { openGlobalSearch } from '@renderer/features/global-search/search-session';
import { ChatFace, FIELD_INPUT_CLASS, Highlighted, PANEL_CLASS, PanelHints, PersonFace, ResultRow, SearchFieldRow, SessionFace } from '@renderer/features/global-search/search-panel-parts';
import { asMounted, getProjectManagerStore } from '@renderer/features/projects/stores/project-selectors';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { isWorkspaceProject } from '@renderer/features/sessions/session-home-project-constants';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { rpc } from '@renderer/lib/ipc';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { openConversation, openIdentity, useNameMatches } from './palette-chats';
import { paletteSessions } from './palette-sessions';
import { recentSessionIds } from './recent-sessions';
import { rankPaletteMatches } from './palette-rank';

const goToSearch = replica({
  name: 'commandPaletteSearch',
  scope: 'device',
  read: (_owner, query: string): Promise<SearchItem[]> => rpc.search.commandPalette({ query }),
  fresh: 5_000,
  keep: 5_000,
});

/** `read`: a row of the search read (tasks, found projects): dimmed while the next words' read is on its way. */
type Row = { id: string; section: string; face: ReactNode; title: string; subtitle?: string; read?: boolean; open: (beside: boolean) => void };

/**
 * Go to (Mod+K / Mod+O, @@@search-panel): by name only — tasks, projects, groups and topics, people and agents — in the
 * search panel's frame, rows and faces; each opens through its one opener (a Ctrl/Cmd pick beside). What was said is the
 * search panel's: the last row hands the words over. `>` first hands the box to the command palette.
 */
export function GoTo({ initialText = '', onDone, onCommands }: { initialText?: string; onDone: () => void; onCommands: (text: string) => void }) {
  const { translate } = useSessionMessages();
  const { navigate } = useNavigate();
  const [text, setText] = useState(initialText);
  const [composition, setComposition] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const search = text.trim();
  const debounced = useDebounce(search, 100);
  const reading = useReplica(goToSearch, [debounced], { keepPrevious: true });
  // Words typed but not settled into a read yet are as unknown as a read on its way: ❌ "nothing found" in between.
  const settled = debounced === search;
  const results = valueOf(reading) ?? null;
  const stale = results !== null && (!settled || (reading.state === 'value' && !!reading.previous));
  const failed = settled ? refreshFailure(reading) : null;
  const sessions = useObserver(() => {
    if (!results) return null;
    const recent = search ? [] : recentSessionIds();
    // Recall opened local tasks beyond the search RPC's newest ten, from existing task rows only.
    const remembered = recent.flatMap(id => {
      const data = sessionRegistry.get(id)?.sessions.get(id)?.data;
      return data && !data.archivedAt && !data.automationRunId && !machineRegistry.machineOf(data.projectId)
        ? [{ kind: 'session' as const, id, projectId: data.projectId, title: data.title, subtitle: '', score: 0, lastInteractedAt: data.lastInteractedAt }] : [];
    });
    return paletteSessions([...results, ...remembered].filter(item => {
      const binding = sessionAgentBindings.bindingFor(item.id);
      return !isRetiredAssistantSession({ agent: binding ? { userId: binding.agentUserId } : null }, sidebarStore.retiredAssistantId);
    }), remoteHostsStore.allListedSessions().map(item => ({ ...item, deviceLabel: remoteHostsStore.device(item.deviceId)!.label })),
    search, sidebarStore.retiredAssistantId, recent);
  });
  // Projects: those the search found, or with no words the first ones on this device (as the switcher listed them).
  const localProjects = useObserver(() => [...getProjectManagerStore().projects].flatMap(([id, store]) =>
    !isWorkspaceProject(store) && asMounted(store) ? [{ id, title: store.name ?? id }] : []));
  const projects = search
    ? (results ? rankPaletteMatches(results, search, (item) => [item.title], { recallOnly: true }).filter((item) => item.kind === 'project') : [])
    : localProjects.slice(0, 5);
  const named = useNameMatches(search, search ? 20 : 5);

  const rows: Row[] = [
    ...(sessions ?? []).map((item): Row => ({
      id: `task:${item.id}`, section: translate(search ? 'palette.tasks' : 'palette.recentTasks'), face: <SessionFace sessionId={item.id} />,
      title: item.title, subtitle: item.deviceLabel, read: true,
      open: (beside) => { if (item.projectId) followLink({ kind: 'session', sessionId: item.id, projectId: item.projectId, ...(beside ? { beside: true as const } : {}) }); },
    })),
    ...projects.map((item): Row => ({
      id: `project:${item.id}`, section: translate('palette.projects'),
      face: <ChatFace chatId={accountProjectsStore.projectOfLocal(item.id)?.chatId ?? item.id} name={item.title} />,
      title: item.title, read: !!search, open: () => navigate('project', { projectId: item.id }),
    })),
    ...named.chats.map(([id, chat]): Row => ({
      id: `chat:${id}`, section: translate(chat.kind === 'topic' ? 'palette.topics' : 'palette.groups'),
      face: <ChatFace chatId={id} name={chat.alias || chat.name || ''} topic={chat.kind === 'topic'} />,
      title: chat.alias || chat.name || '', open: (beside) => openConversation(id, beside),
    })),
    ...named.people.map((person): Row => ({
      id: `person:${person.id}`, section: translate('palette.contacts'), face: <PersonFace userId={person.id} name={person.name} />,
      title: person.name, open: (beside) => openIdentity(person.id, beside),
    })),
    ...(search ? [{
      id: 'search-messages', section: '', title: translate('palette.searchMessages', { query: search }),
      face: <span className="grid shrink-0 place-items-center text-foreground/45" style={{ width: ONE_LIST_AVATAR_PX, height: ONE_LIST_AVATAR_PX }}><Search size={16} /></span>,
      open: () => openGlobalSearch({ text: search }),
    }] : []),
  ];
  const selected = selectedId && rows.some((row) => row.id === selectedId) ? selectedId : rows[0]?.id ?? null;
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' }); }, [selected]);
  const open = (row: Row, beside: boolean) => { onDone(); row.open(beside); };
  const move = (direction: 1 | -1) => {
    const at = rows.findIndex((row) => row.id === selected);
    setSelectedId(rows[Math.min(rows.length - 1, Math.max(0, at + direction))]?.id ?? null);
  };
  const change = (value: string) => {
    if (value.startsWith('>')) { onCommands(value); return; }
    setText(value);
    setSelectedId(null);
  };

  return (
    <div className={PANEL_CLASS} data-testid="go-to">
      <SearchFieldRow>
        <input autoFocus value={composition ?? text} data-testid="go-to-input" aria-label={translate('palette.switchPlaceholder')}
          placeholder={translate('palette.switchPlaceholder')} className={FIELD_INPUT_CLASS}
          onCompositionStart={(event) => setComposition(event.currentTarget.value)}
          onCompositionEnd={(event) => { setComposition(null); change(event.currentTarget.value); }}
          onChange={(event) => { if (composition === null) change(event.target.value); else setComposition(event.target.value); }}
          onKeyDown={(event) => {
            if (composition !== null || isImeComposing(event)) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1); }
            else if (event.key === 'Enter') {
              event.preventDefault();
              const row = rows.find((candidate) => candidate.id === selected);
              if (row) open(row, event.metaKey || event.ctrlKey);
            }
          }} />
      </SearchFieldRow>
      <div ref={listRef} data-stale={stale || undefined} aria-busy={stale || undefined} role="listbox" aria-label={translate('palette.switchPlaceholder')}
        className="min-h-0 flex-1 overflow-y-auto border-t border-foreground/[0.08] px-2 pb-2">
        {failed && <ReadFailedLine className="p-2" message={translate('palette.searchFailed')} onRetry={retryOf(reading)} />}
        {!sessions && !failed && (
          <div data-testid="go-to-pending" className="px-2 pt-2">{[0, 1, 2].map((row) => <Unknown key={row} className="my-2 block w-48" />)}</div>
        )}
        {rows.map((row, index) => (
          // Only the read's rows are dimmed while stale: the names and the search-messages row are the current words'.
          <div key={row.id} className={row.read && stale ? 'gg-stale' : undefined}>
            {row.section && rows[index - 1]?.section !== row.section ? <SectionLabel>{row.section}</SectionLabel> : null}
            <ResultRow id={row.id} testId="go-to-row" face={row.face} title={<Highlighted text={row.title} query={search} />} subtitle={row.subtitle} selected={row.id === selected}
              onSelect={() => { if (row.id !== selected) setSelectedId(row.id); }} onOpen={(beside) => open(row, beside)} />
          </div>
        ))}
      </div>
      <PanelHints hints={[{ keys: ['ArrowUp', 'ArrowDown'], label: translate('common.navigate') }, { keys: ['Enter'], label: translate('common.select') }]}
        end={{ keys: [], label: translate('palette.prefixHint') }} />
    </div>
  );
}
