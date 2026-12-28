import { useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { SettingsPageFrame, SettingsPageHead } from '@/components/chat/groupSettingsUi';
import { settingsBodyStyle } from '@/components/chat/groupSettingsStyles';
import { SessionAvatar } from '@/components/session-watch/StatusGlyph';
import { ListRow } from '@/components/ui/ListRow';
import { useMenuSearch } from '@/components/ui/Menu';
import { SearchField } from '@/components/ui/SearchField';
import { useShownAgentName } from '@/hooks/useShownAgentName';
import { agentStatusText } from '@/lib/agentStatusText';
import { mountedSessionPresentation } from '@renderer/features/sidebar/sidebar-store';
import { appState } from '@renderer/lib/stores/app-state';
import { openSessionInSessionWhenReady } from './open-session-in-session';
import type { SessionStore } from './page-sessions-store';
import { sessionAgentBindings } from './stores/session-agent-bindings';

export const ChildSessionsPage = observer(function ChildSessionsPage({ entries, title, onBack }: {
  entries: [string, SessionStore][]; title: string; onBack: () => void;
}) {
  const names = useShownAgentName(entries.map(([id, { data }]) => ({
    name: data.title || id, agentType: data.providerId, createdAt: data.createdAt,
  })));
  const { search, shown } = useMenuSearch(entries.map(([id, child], index) => ({ id, child, name: names[index]! })), row => row.name);
  useEffect(() => { if (!entries.length) onBack(); }, [entries.length, onBack]);
  return (
    <SettingsPageFrame page="children">
      <SettingsPageHead title={title} onBack={onBack} />
      <div style={settingsBodyStyle} data-testid="session-details-child-list">
        {search && <SearchField placeholder={search.placeholder} aria-label={search.placeholder} value={search.value}
          onChange={event => search.onChange(event.target.value)} />}
        {search?.empty && <p role="status" className="text-[var(--muted-fg)]">{search.noResults}</p>}
        {shown.map(({ id, child, name }) => {
          const agentId = sessionAgentBindings.bindingFor(id)?.agentUserId;
          const presentation = mountedSessionPresentation(child, agentId);
          const open = () => {
            const target = { projectId: child.data.projectId, sessionId: id };
            onBack();
            appState.navigation.navigate('session', target);
            openSessionInSessionWhenReady(target);
          };
          return <ListRow key={id} role="button" tabIndex={0} data-testid="session-details-child"
            leading={<SessionAvatar agentId={agentId} sessionId={id} presentation={presentation} />}
            title={<span className="block whitespace-normal [overflow-wrap:anywhere]">{name}</span>}
            subtitle={presentation ? agentStatusText(presentation.label) : undefined}
            onClick={open} onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
            }} />;
        })}
      </div>
    </SettingsPageFrame>
  );
});
