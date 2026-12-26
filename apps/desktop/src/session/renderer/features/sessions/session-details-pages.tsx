import { useCallback, useState, type ReactNode } from 'react';
import type { InstructionsNav } from '@/components/agentsettings/instructionsNav';
import { AgentDmWebhookPages } from '@/components/chat/AgentDmWebhookPages';
import { DmWebhookRow } from '@/components/chat/DmWebhookEntry';
import { DetailsPage, DetailsRow } from '@/components/details/DetailsParts';
import type { AgentDetails } from '@/lib/agentDetailsBridge';
import { agentPageSlotKey, readShellSlots, type AgentPage, type AgentPageSlotElement } from '@/lib/shellSlots';
import { FileText, Users } from '@/lib/icons';
import { useTranslation } from 'react-i18next';
import { AgentFoldersPage, AgentFoldersRow } from './agent-folders-details';

/**
 * The agent details' rows that open a page of their own over the details: 「指令」 and 「所在的群」 (my agent's, drawn
 * by the shell into the element left here), 「设备与文件夹」 (its one folder chat) and 「Webhook」 (its private chat takes
 * webhooks on the group's chain, the recipient fixed to the agent). `over` is the open page, replacing the details until
 * its back; `rows` sit at the top of the details' list.
 */
export function useSessionDetailsPages({ folderChat, privateChat, agentId, agentName, owned, groups, instructions }: {
  folderChat: string | null; privateChat: string | null; agentId: string | undefined; agentName: string;
  /** My agent: it has the pages that change it. */
  owned: boolean;
  groups: AgentDetails['groups'];
  instructions: InstructionsNav;
}) {
  const { t } = useTranslation('agents');
  const [page, setPage] = useState<AgentPage | 'folders' | 'webhooks' | null>(null);
  const back = useCallback(() => setPage(null), []);
  const over = owned && agentId && (page === 'instructions' || page === 'groups') ? <ShellPage key={page} agentId={agentId} page={page} nav={instructions} onBack={back} />
    : page === 'folders' && folderChat ? <AgentFoldersPage chatId={folderChat} onBack={back} />
      : page === 'webhooks' && privateChat ? <DetailsPage testId="session-details-webhooks">
        <AgentDmWebhookPages key={privateChat} chatId={privateChat} agentName={agentName} onBack={back} />
      </DetailsPage> : null;
  const rows: ReactNode = <>
    {owned ? <DetailsRow icon={<FileText />} label={t('settings.instructions.title')} testId="session-details-instructions" chevron
      onClick={() => setPage('instructions')} /> : null}
    {owned ? <DetailsRow icon={<Users />} label={t('details.groups.title')} testId="session-details-groups" chevron={groups !== 0}
      end={typeof groups !== 'number' ? undefined : groups ? t('details.groups.count', { count: groups }) : t('details.groups.none')}
      onClick={groups === 0 ? undefined : () => setPage('groups')} /> : null}
    {folderChat ? <AgentFoldersRow chatId={folderChat} inPrivateChat={folderChat === privateChat} onOpen={() => setPage('folders')} /> : null}
    {owned && privateChat ? <DmWebhookRow chatId={privateChat} onOpen={() => setPage('webhooks')} testId="session-details-webhooks-row" /> : null}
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
