import { useObserver } from 'mobx-react-lite';
import { useState } from 'react';
import { followLink } from '@/lib/guguLinks';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { pickSections, TOPICS_SHOWN, type PickSection } from '@/lib/pick/pickSections';
import { conversationSections, useOrderAtOpen } from '@/lib/pick/sources';
import { useSidebarChatView } from '@/lib/sidebarChatsBridge';
import { refreshFailure, ofMachine, replica, retryOf, useReplica } from '@/lib/replica';
import { PickList } from '@/components/pick/PickList';
import { usePickKeys } from '@/components/pick/usePickKeys';
import { Unknown } from '@/components/ui/Unknown';
import { Search } from '@/lib/icons';
import { AVATAR_PX } from '@/components/Avatar';
import type { SearchItem } from '@shared/core/search';
import { isRetiredAssistantAgent } from '@gugu/core/shared/retiredAssistant';
import { openGlobalSearch } from '@renderer/features/global-search/search-session';
import { FIELD_INPUT_CLASS, FINDER_COLUMNS, Highlighted, OtherDevice, PANEL_CLASS, PanelHints, ResultRow, SearchFieldRow, SessionFace } from '@renderer/features/global-search/search-panel-parts';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useNamedItems, useSidebarConversations, type FoundItem } from './palette-chats';
import { paletteSessions } from './palette-sessions';
import { recentSessionIds } from './recent-sessions';

const goToSearch = replica({
  name: 'commandPaletteSearch',
  ...ofMachine,
  read: (_owner, query: string): Promise<SearchItem[]> => rpc.search.commandPalette({ query }),
  fresh: 5_000,
  keep: 5_000,
});

/** How many conversations, topics or people are drawn before 「还有更多」. */
const ROWS_SHOWN = 20;

function useGoToDestinations(search: string, tasks: readonly FoundItem[], tasksSettled: boolean): PickSection<FoundItem>[] {
  const { translate } = useSessionMessages();
  const named = useNamedItems(!!search.trim());
  const conversations = useOrderAtOpen(named.conversations);
  const listed = useSidebarConversations();
  const summaries = useChatSummaries();
  const viewed = useSidebarChatView().focusedChatId ?? '';
  const hereId = summaries.get(viewed)?.sourceChatId ?? viewed;
  const group = summaries.get(hereId);
  const here = group?.kind === 'group' ? { id: hereId, name: group.alias || group.name || '' } : null;
  const agents = { id: 'tasks', title: translate(search ? 'palette.tasks' : 'palette.recentTasks'), items: tasks, recalled: true };
  if (!search) {
    // Both recent lists are local. Keep DMs behind the agent read so an agent and its DM share one row.
    // Topics live under their source conversation and never have a top-level sidebar row.
    const topics = conversations.filter(chat => {
      if (!chat.parentId || (chat.parentId !== hereId && !listed.has(chat.parentId))) return false;
      const topic = summaries.get(chat.id);
      return topic?.kind === 'topic' && !topic.hidden && topic.status !== 'archived';
    });
    const shown = conversations.filter(chat => listed.has(chat.id));
    const groups = shown.filter(chat => summaries.get(chat.id)?.kind === 'group');
    return [
      { id: 'recent-topics', title: translate('palette.recentTopics'), items: topics, show: TOPICS_SHOWN },
      { id: 'recent-groups', title: translate('palette.recentGroups'), items: groups, show: TOPICS_SHOWN },
      agents,
      { id: 'chats', title: translate('palette.chats'), items: tasksSettled ? shown : [], show: ROWS_SHOWN },
    ];
  }
  return [
    agents,
    ...conversationSections(conversations, here, true, translate).map(section => ({ show: ROWS_SHOWN, ...section })),
    { id: 'contacts', title: translate('palette.contacts'), items: named.people, show: ROWS_SHOWN },
  ];
}

/** The same local and remote agent titles, recent order and destinations in search and the command palette. */
export function usePaletteTasks(search: string, enabled: boolean) {
  const debounced = useDebounce(search, 100);
  const reading = useReplica(goToSearch, enabled ? [debounced] : null, { keepPrevious: true });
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
    return paletteSessions(local, remoteHostsStore.allListedSessions(), search, assistantId, recent).map(({ id, projectId, title }): FoundItem => ({
      // My agent's private chat is its task: found by either, it is listed once, as the task.
      id: `task:${id}`, agent: true, name: title, sameAs: sessionAgentBindings.bindingFor(id)?.agentUserId, face: () => <SessionFace sessionId={id} />, badge: <OtherDevice sessionId={id} />,
      open: (beside) => { if (projectId) followLink({ kind: 'session', sessionId: id, projectId, ...(beside ? { beside: true as const } : {}) }); },
    }));
  });
  const tasks = useOrderAtOpen(sessions ?? [], results && !stale ? search : null);
  return { tasks, sessions, failed, stale, reading };
}

/**
 * @@@search-panel Go to (after removing the command prefix): find by name, Ctrl/Cmd opens beside. Search messages hands the query
 * to global search, and a leading `>` switches to commands.
 */
export function GoTo({ initialText = '', onDone, onCommands }: { initialText?: string; onDone: () => void; onCommands: (text: string) => void }) {
  const { translate } = useSessionMessages();
  const [text, setText] = useState(initialText);
  const [composition, setComposition] = useState<string | null>(null);
  const search = text.trim();
  const { tasks, sessions, failed, stale, reading } = usePaletteTasks(search, true);
  const destinations = useGoToDestinations(search, tasks, !!sessions || !!failed);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const sections = pickSections<FoundItem>([
    ...destinations,
    { id: 'search', recalled: true, items: search ? [{
      id: 'search-messages', name: translate('palette.searchMessages', { query: search }), open: () => openGlobalSearch({ text: search }),
      face: () => <span className="grid shrink-0 place-items-center text-foreground/45" style={{ width: AVATAR_PX.sm, height: AVATAR_PX.sm }}><Search size={16} /></span>,
    }] : [] },
  ], search, expanded);
  const keys = usePickKeys(sections, text, true);
  const open = (row: FoundItem, beside: boolean) => { onDone(); row.open(beside); };
  const change = (value: string) => {
    if (value.startsWith('>')) { onCommands(value); return; }
    setText(value);
  };

  return (
    <div className={`${PANEL_CLASS} ${FINDER_COLUMNS}`} data-testid="go-to">
      <SearchFieldRow>
        <input autoFocus value={composition ?? text} data-testid="go-to-input" aria-label={translate('palette.switchPlaceholder')}
          placeholder={translate('palette.switchPlaceholder')} className={FIELD_INPUT_CLASS}
          onCompositionStart={(event) => setComposition(event.currentTarget.value)}
          onCompositionEnd={(event) => { setComposition(null); change(event.currentTarget.value); }}
          onChange={(event) => { if (composition === null) change(event.target.value); else setComposition(event.target.value); }}
          onKeyDown={(event) => { if (composition === null) keys.onKeyDown(event); }} />
      </SearchFieldRow>
      <div ref={keys.setList} data-stale={stale || undefined} aria-busy={stale || undefined} role="listbox" aria-label={translate('palette.switchPlaceholder')}
        className="min-h-0 flex-1 overflow-y-auto border-t border-foreground/[0.08] px-2 pb-2">
        {failed && <ReadFailedLine className="p-2" message={translate('palette.searchFailed')} onRetry={retryOf(reading)} />}
        {!sessions && !failed && (search || !sections.length) && (
          <div data-testid="go-to-pending" className="px-2 pt-2">{[0, 1, 2].map((row) => <Unknown key={row} className="my-2 block w-48" />)}</div>
        )}
        <PickList sections={sections} onMore={(id) => setExpanded((open) => new Set([...open, id]))} row={(row) => (
          // Only the read's rows are dimmed while stale: the names and the search-messages row are the current words'.
          <div className={stale && row.id.startsWith('task:') ? 'gg-stale' : undefined}>
            <ResultRow id={row.id} testId="go-to-row" face={(row.lead ?? row.face)()} title={row.id === 'search-messages' ? row.name : <Highlighted text={row.name} query={search} />} accessory={row.badge} subtitle={row.hint} selected={row.id === keys.active}
              onSelect={() => { if (row.id !== keys.active) keys.setActive(row.id); }} onOpen={(beside) => open(row, beside)} />
          </div>
        )} />
      </div>
      <PanelHints hints={[{ keys: [], label: translate('palette.prefixHint') }]} />
    </div>
  );
}
