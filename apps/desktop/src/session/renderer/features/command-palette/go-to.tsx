import { useObserver } from 'mobx-react-lite';
import { useState, type ReactNode } from 'react';
import { followLink } from '@/lib/guguLinks';
import { isImeComposing } from '@/lib/ime';
import { refreshFailure, replica, retryOf, useReplica } from '@/lib/replica';
import { SectionLabel } from '@/components/ui/SectionLabel';
import { Unknown } from '@/components/ui/Unknown';
import { Search } from '@/lib/icons';
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList';
import type { SearchItem } from '@shared/core/search';
import { isRetiredAssistantAgent } from '@gugu/core/shared/retiredAssistant';
import { openGlobalSearch } from '@renderer/features/global-search/search-session';
import { FIELD_INPUT_CLASS, Highlighted, nameRows, OtherDevice, PANEL_CLASS, PanelHints, ResultRow, SearchFieldRow, SessionFace, useRevealSelected } from '@renderer/features/global-search/search-panel-parts';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useNameMatches } from './palette-chats';
import { paletteSessions } from './palette-sessions';
import { recentSessionIds } from './recent-sessions';

const goToSearch = replica({
  name: 'commandPaletteSearch',
  scope: 'device',
  read: (_owner, query: string): Promise<SearchItem[]> => rpc.search.commandPalette({ query }),
  fresh: 5_000,
  keep: 5_000,
});

/** `read`: a row of the search read (tasks, found projects): dimmed while the next words' read is on its way. */
type Row = { id: string; section: string; face: ReactNode; title: string; accessory?: ReactNode; read?: boolean; open: (beside: boolean) => void };

/**
 * @@@search-panel Go to (Mod+K / Mod+O): find by name, Ctrl/Cmd opens beside. Search messages hands the query
 * to global search, and a leading `>` switches to commands.
 */
export function GoTo({ initialText = '', onDone, onCommands }: { initialText?: string; onDone: () => void; onCommands: (text: string) => void }) {
  const { translate } = useSessionMessages();
  const [text, setText] = useState(initialText);
  const [composition, setComposition] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const search = text.trim();
  const debounced = useDebounce(search, 100);
  const reading = useReplica(goToSearch, [debounced], { keepPrevious: true });
  // Words typed but not settled into a read yet are as unknown as a read on its way: ❌ "nothing found" in between.
  const settled = debounced === search;
  const results = reading.state === 'value' ? reading.value : null;
  const stale = reading.state === 'value' && (!settled || !!reading.previous);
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
    const assistantId = sidebarStore.retiredAssistantId;
    const local = [...results, ...remembered].filter(({ id }) =>
      !isRetiredAssistantAgent(sessionAgentBindings.bindingFor(id)?.agentUserId, assistantId));
    const found = paletteSessions(local, remoteHostsStore.allListedSessions(), search, assistantId, recent);
    // My agent's 1:1 is its task: the agent found by name opens that same row, so it is listed once, as the task.
    const agents = new Set(found.flatMap(item => sessionAgentBindings.bindingFor(item.id)?.agentUserId ?? []));
    return { found, agents };
  });
  // Names only for typed words, as in global search: with nothing typed there is no name to match, and the
  // unranked contact list would put agents nobody uses above the recent ones.
  const named = useNameMatches(search, 20, !!search);

  const rows: Row[] = [
    ...(sessions?.found ?? []).map((item): Row => ({
      id: `task:${item.id}`, section: translate(search ? 'palette.tasks' : 'palette.recentTasks'), face: <SessionFace sessionId={item.id} />,
      title: item.title, accessory: <OtherDevice sessionId={item.id} />, read: true,
      open: (beside) => { if (item.projectId) followLink({ kind: 'session', sessionId: item.id, projectId: item.projectId, ...(beside ? { beside: true as const } : {}) }); },
    })),
    ...nameRows(named).filter(row => !sessions?.agents.has(row.id)).map((row): Row => ({
      id: `${row.section === 'contacts' ? 'person' : 'chat'}:${row.id}`, section: translate(row.section === 'contacts' ? 'palette.contacts' : row.section === 'topics' ? 'palette.topics' : 'palette.groups'), face: row.face,
      title: row.name, accessory: row.accessory, open: row.open,
    })),
    ...(search ? [{
      id: 'search-messages', section: '', title: translate('palette.searchMessages', { query: search }),
      face: <span className="grid shrink-0 place-items-center text-foreground/45" style={{ width: ONE_LIST_AVATAR_PX, height: ONE_LIST_AVATAR_PX }}><Search size={16} /></span>,
      open: () => openGlobalSearch({ text: search }),
    }] : []),
  ];
  const selectedIndex = Math.max(0, rows.findIndex((row) => row.id === selectedId));
  const selected = rows[selectedIndex];
  const [list, setList] = useState<HTMLDivElement | null>(null);
  useRevealSelected(list, selected?.id);
  const open = (row: Row, beside: boolean) => { onDone(); row.open(beside); };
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
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const next = Math.min(rows.length - 1, Math.max(0, selectedIndex + (event.key === 'ArrowDown' ? 1 : -1)));
              setSelectedId(rows[next]?.id ?? null);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (selected) open(selected, event.metaKey || event.ctrlKey);
            }
          }} />
      </SearchFieldRow>
      <div ref={setList} data-stale={stale || undefined} aria-busy={stale || undefined} role="listbox" aria-label={translate('palette.switchPlaceholder')}
        className="min-h-0 flex-1 overflow-y-auto border-t border-foreground/[0.08] px-2 pb-2">
        {failed && <ReadFailedLine className="p-2" message={translate('palette.searchFailed')} onRetry={retryOf(reading)} />}
        {!sessions && !failed && (
          <div data-testid="go-to-pending" className="px-2 pt-2">{[0, 1, 2].map((row) => <Unknown key={row} className="my-2 block w-48" />)}</div>
        )}
        {rows.map((row, index) => (
          // Only the read's rows are dimmed while stale: the names and the search-messages row are the current words'.
          <div key={row.id} className={row.read && stale ? 'gg-stale' : undefined}>
            {row.section && rows[index - 1]?.section !== row.section ? <SectionLabel>{row.section}</SectionLabel> : null}
            <ResultRow id={row.id} testId="go-to-row" face={row.face} title={<Highlighted text={row.title} query={search} />} accessory={row.accessory} selected={row.id === selected?.id}
              onSelect={() => { if (row.id !== selected?.id) setSelectedId(row.id); }} onOpen={(beside) => open(row, beside)} />
          </div>
        ))}
      </div>
      <PanelHints hints={[{ keys: ['ArrowUp', 'ArrowDown'], label: translate('common.navigate') }, { keys: ['Enter'], label: translate('common.select') }]}
        end={{ keys: [], label: translate('palette.prefixHint') }} />
    </div>
  );
}
