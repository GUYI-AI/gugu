import { useEffect, useState, type ReactNode } from 'react';
import { isPhoneDevice } from '@gugu/core/cloud/devices';
import { ChatAreaEmpty } from '@/components/chat/ChatAreaEmpty';
import { readableTopic } from '@/lib/readableTopic';
import { useReplica, valueOf } from '@/lib/replica';
import { notify } from '@/lib/notices';
import { messageForUser } from '@/lib/userFacingError';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useAvatarIdentity } from '@/lib/avatarIdentity';
import { agentConversationOf, isMissingConversation, openOwnedAgentBlock, OpeningSuperseded, useOwnedAgentEntries } from '@/lib/ownedAgentConversation';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { screenLayout } from '@renderer/app/screen-layout';
import { useDeviceSessions, useDirectoryDevices, directoryRows } from '@renderer/lib/remote-sessions/session-directory';

/**
 * The one guard where a chat becomes a block: an owned agent's DM (a block restored after a restart, a history step) is its
 * task, never an IM pane or resource slots: the task opens and the chat block leaves the layout, so a split it was saved in
 * keeps its other blocks and never brings it back. Its peer's identity can arrive after the summary; the block is judged then.
 * With no conversation to open the block stays and says so, once every reachable machine's list has been read; one that
 * lists the agent later has it opened then.
 */
export function OwnedAgentChatBoundary({ chatId, children }: { chatId: string; children: ReactNode }) {
  const ready = useOwnedAgentEntries();
  const chat = useChatSummaries().get(chatId);
  const topic = useReplica(readableTopic, chat ? null : [chatId]);
  const privateChat = chat?.kind === 'dm';
  useAvatarIdentity(privateChat ? chat.peerUserId ?? '' : '');
  const agentId = agentConversationOf(chat?.kind, chat?.peerUserId);
  const devices = useDirectoryDevices();
  const listed = useDeviceSessions((live) => agentId !== null && directoryRows(devices, live).some((row) => row.session.agent?.userId === agentId));
  const reading = useDeviceSessions((live) => devices.some((device) => device.is_online
    // A phone's list is read only while something asks for it (usePhoneSessionDirectory).
    && (live[device.device_id]?.loading ?? !isPhoneDevice(device))));
  const { translate } = useSessionMessages();
  const [missing, setMissing] = useState<{ chatId: string; onPhone: boolean } | null>(null);
  useEffect(() => {
    if (agentId === null) return;
    const forget = () => screenLayout.forgetContent({ kind: 'chat', chatId });
    openOwnedAgentBlock(chatId, {
      resolve: forget,
      reject: (error) => {
        if (error instanceof OpeningSuperseded) return;
        // Also when another block asked meanwhile: this answer is about this block's own conversation.
        if (isMissingConversation(error)) return setMissing({ chatId, onPhone: (error as { code?: string }).code === 'phone_agent_conversation_missing' });
        forget();
        notify({ tier: 'error', title: messageForUser(error) });
      },
    });
  }, [chatId, agentId, listed]);
  if (agentId !== null && missing?.chatId === chatId && !reading) {
    return <ChatAreaEmpty caption={translate(missing.onPhone ? 'agentConversation.missingOnPhone' : 'agentConversation.missingHere')} />;
  }
  if ((!chat && !valueOf(topic)) || (privateChat && !ready) || agentId !== null) return null;
  return children;
}
