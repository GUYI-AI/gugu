import { useState } from 'react';
import { AgentDmWebhookPages } from '@/components/chat/AgentDmWebhookPages';
import { DmWebhookRow } from '@/components/chat/DmWebhookEntry';
import { DetailsPage } from '@/components/details/DetailsParts';
import { AgentFoldersPage, AgentFoldersRow } from './agent-folders-details';

/**
 * The agent details' rows that open a page of their own over the details: 「设备与文件夹」 (its one folder chat) and
 * 「Webhook」 (its private chat takes webhooks on the group's chain, the recipient fixed to the agent). `over` is the
 * open page, replacing the details until its back; `rows` sit at the top of the details' list.
 */
export function useSessionDetailsPages({ folderChat, privateChat, agentId, agentName }: {
  folderChat: string | null; privateChat: string | null; agentId: string | undefined; agentName: string;
}) {
  const [page, setPage] = useState<'folders' | 'webhooks' | null>(null);
  const back = () => setPage(null);
  const over = page === 'folders' && folderChat ? <AgentFoldersPage chatId={folderChat} onBack={back} />
    : page === 'webhooks' && privateChat ? <DetailsPage testId="session-details-webhooks">
      <AgentDmWebhookPages key={privateChat} chatId={privateChat} agentName={agentName} onBack={back} />
    </DetailsPage> : null;
  const rows = <>
    {folderChat ? <AgentFoldersRow chatId={folderChat} inPrivateChat={folderChat === privateChat} onOpen={() => setPage('folders')} /> : null}
    {agentId && privateChat ? <DmWebhookRow chatId={privateChat} onOpen={() => setPage('webhooks')} testId="session-details-webhooks-row" /> : null}
  </>;
  return { over, rows };
}
