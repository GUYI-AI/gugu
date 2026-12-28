import { useCallback, useState, type ReactNode } from 'react';
import type { InstructionsNav } from '@/components/agentsettings/instructionsNav';
import { AgentDmWebhookPages } from '@/components/chat/AgentDmWebhookPages';
import { WebhookRow } from '@/components/chat/WebhookEntry';
import { DetailsPage, DetailsRow } from '@/components/details/DetailsParts';
import type { AgentDetails } from '@/lib/agentDetailsBridge';
import { agentPageSlotKey, readShellSlots, type AgentPage, type AgentPageSlotElement } from '@/lib/shellSlots';
import { FileText, GitFork, Users } from '@/lib/icons';
import { useTranslation } from 'react-i18next';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { sessionRegistry } from './stores/session-registry';
import { ChildSessionsPage } from './child-sessions-page';
import { AgentFoldersPage, AgentFoldersRow } from './agent-folders-details';

/**
 * The shell draws instructions and groups for the owner. Folders, webhooks and child agents use the same
 * page navigation. The selected page replaces the details list until the user goes back.
 */
export function useSessionDetailsPages({ sessionId, folderChat, privateChat, agentId, agentName, owned, groups, instructions }: {
  sessionId: string; folderChat: string | null; privateChat: string | null; agentId: string | undefined; agentName: string;
  /** My agent: it has the pages that change it. */
  owned: boolean;
  groups: AgentDetails['groups'];
  instructions: InstructionsNav;
}) {
  const { t } = useTranslation('agents');
  const { translate } = useSessionMessages();
  const children = [...sessionRegistry.allSessions()].filter(([, child]) => child.data.parentSessionId === sessionId);
  const [page, setPage] = useState<AgentPage | 'folders' | 'webhooks' | 'children' | null>(null);
  const back = useCallback(() => setPage(null), []);
  const over = owned && agentId && (page === 'instructions' || page === 'groups') ? <ShellPage key={page} agentId={agentId} page={page} nav={instructions} onBack={back} />
    : page === 'folders' && folderChat ? <AgentFoldersPage chatId={folderChat} onBack={back} />
      : page === 'webhooks' && privateChat ? <DetailsPage testId="session-details-webhooks">
        <AgentDmWebhookPages key={privateChat} chatId={privateChat} agentName={agentName} onBack={back} />
      </DetailsPage>
      : page === 'children' ? <ChildSessionsPage entries={children} title={translate('details.children')} onBack={back} /> : null;
  const rows: ReactNode = <>
    {owned ? <DetailsRow icon={<FileText />} label={t('settings.instructions.title')} testId="session-details-instructions" chevron
      onClick={() => setPage('instructions')} /> : null}
    {owned ? <DetailsRow icon={<Users />} label={t('details.groups.title')} testId="session-details-groups" chevron={groups !== 0}
      end={typeof groups !== 'number' ? undefined : groups ? t('details.groups.count', { count: groups }) : t('details.groups.none')}
      onClick={groups === 0 ? undefined : () => setPage('groups')} /> : null}
    {folderChat ? <AgentFoldersRow chatId={folderChat} inPrivateChat={folderChat === privateChat} onOpen={() => setPage('folders')} /> : null}
    {owned && privateChat ? <WebhookRow chatId={privateChat} onOpen={() => setPage('webhooks')} testId="session-details-webhooks-row" /> : null}
    {children.length ? <DetailsRow icon={<GitFork />} label={translate('details.children')} testId="session-details-children"
      end={children.length} chevron onClick={() => setPage('children')} /> : null}
  </>;
  return { over, rows };
}

/** The room the shell draws one of its pages into (components/AgentDetailsHost). */
function ShellPage({ agentId, page, nav, onBack }: { agentId: string; page: AgentPage; nav: InstructionsNav; onBack: () => void }) {
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const key = agentPageSlotKey(page, agentId);
    (element as AgentPageSlotElement).agentPage = { nav, onBack };
    readShellSlots()?.setSlot(key, element);
    return () => readShellSlots()?.setSlot(key, null);
  }, [agentId, page, nav, onBack]);
  return <div ref={ref} className="relative flex min-h-0 flex-1 flex-col" data-testid={`session-details-page-${page}`} />;
}
