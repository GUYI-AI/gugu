import { observer } from 'mobx-react-lite';
import { SettingsPageFrame, SettingsPageHead } from '@/components/chat/groupSettingsUi';
import { settingsBodyStyle } from '@/components/chat/groupSettingsStyles';
import { AgentFamilyOutline } from '@/components/contacts/AgentFamilies';
import { rowKeyActivate } from '@/components/contacts/contactsPanelStyles';
import { SessionAvatar } from '@/components/session-watch/StatusGlyph';
import { useMenuSearch } from '@/components/ui/Menu';
import { SearchField } from '@/components/ui/SearchField';
import { useShownAgentName } from '@/hooks/useShownAgentName';
import { cn } from '@/lib/cn';
import { appState, sidebarStore } from '@renderer/lib/stores/app-state';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { openSessionInSessionWhenReady } from './open-session-in-session';
import { sessionAgentBindings } from './stores/session-agent-bindings';

// Follow the sidebar's resolved edges. A raw parent id can point outside the visible tree or form a cycle.
export function familyOf(sessionId: string) {
  const { nodeById } = sidebarStore.placement;
  let root = nodeById.get(sessionId);
  if (!root) return null;
  while (root.item.parentSessionId) {
    const parent = nodeById.get(root.item.parentSessionId);
    if (!parent?.children.includes(root)) break;
    root = parent;
  }
  if (!root.children.length) return null;
  const entries = [root];
  for (const node of entries) entries.push(...node.children);
  return { root, entries };
}

export const AgentFamilyPage = observer(function AgentFamilyPage({ family, title, sessionId, onBack }: {
  family: NonNullable<ReturnType<typeof familyOf>>; title: string; sessionId: string; onBack: () => void;
}) {
  const { translate } = useSessionMessages();
  const names = useShownAgentName(family.entries.map(({ item }) => ({ name: item.title || item.id, createdAt: item.createdAt })));
  const labels = new Map(family.entries.map(({ item }, i) => [item.id, names[i]!]));
  const { search, shown } = useMenuSearch(family.entries, ({ item }) => labels.get(item.id)!);
  const matches = new Set(shown);
  return (
    <SettingsPageFrame page="family">
      <SettingsPageHead title={title} onBack={onBack} />
      <div style={settingsBodyStyle} data-testid="session-details-child-list">
        {search && <SearchField placeholder={search.placeholder} aria-label={search.placeholder} value={search.value}
          onChange={event => search.onChange(event.target.value)} />}
        {search?.empty && <p role="status" className="text-[var(--muted-fg)]">{search.noResults}</p>}
        <AgentFamilyOutline root={family.root} keyOf={node => node.item.id} expanded>
          {node => {
            const { id, projectId, presentation } = node.item;
            const agentId = sessionAgentBindings.bindingFor(id)?.agentUserId ?? sidebarStore.remoteSession(projectId, id)?.summary.agent?.userId;
            const current = id === sessionId;
            const open = () => {
              onBack();
              if (current) return;
              const target = { projectId, sessionId: id };
              appState.navigation.navigate('session', target);
              openSessionInSessionWhenReady(target);
            };
            return (
              <div role="button" tabIndex={0} aria-current={current || undefined} data-selected={current || undefined}
                data-testid="session-details-child" data-session-id={id} onClick={open} onKeyDown={rowKeyActivate(open)}
                className={cn('gg-row flex min-h-[40px] items-center gap-[var(--row-gap)] rounded-[var(--radius-control)] !px-2 !py-1 cursor-pointer', !matches.has(node) && 'opacity-40')}>
                <SessionAvatar agentId={agentId} sessionId={id} presentation={presentation ?? null} />
                <span data-agent-name className="min-w-0 whitespace-normal text-[length:var(--font-body)] font-medium [overflow-wrap:anywhere]">{labels.get(id)}</span>
                {current && <span className="ml-auto shrink-0 text-xs text-[var(--muted-fg)]">{translate('details.currentAgent')}</span>}
              </div>
            );
          }}
        </AgentFamilyOutline>
      </div>
    </SettingsPageFrame>
  );
});
