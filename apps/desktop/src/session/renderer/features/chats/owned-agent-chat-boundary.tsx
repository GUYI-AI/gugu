import { useEffect, type ReactNode } from 'react';
import { readableTopic } from '@/lib/readableTopic';
import { useReplica, valueOf } from '@/lib/replica';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useAvatarIdentity } from '@/lib/avatarIdentity';
import { isOwnedAgentPeer, openOwnedAgentEntry, useOwnedAgentEntries } from '@/lib/ownedAgentConversation';
import { screenLayout } from '@renderer/app/screen-layout';

/**
 * The one guard where a chat becomes a block: an owned agent's DM (a block restored after a restart, a history step) is its
 * task, never an IM pane or resource slots: the task opens and the chat block leaves the layout, so a split it was saved in
 * keeps its other blocks and never brings it back. Its peer's identity can arrive after the summary; the block is judged then.
 */
export function OwnedAgentChatBoundary({ chatId, children }: { chatId: string; children: ReactNode }) {
  const ready = useOwnedAgentEntries();
  const chat = useChatSummaries().get(chatId);
  const topic = useReplica(readableTopic, chat ? null : [chatId]);
  const privateChat = chat?.kind === 'dm' || chat?.kind === 'ai';
  useAvatarIdentity(privateChat ? chat.peerUserId ?? '' : '');
  const owned = privateChat && isOwnedAgentPeer(chat.peerUserId);
  useEffect(() => { if (owned && openOwnedAgentEntry(chatId)) screenLayout.forgetContent({ kind: 'chat', chatId }); }, [chatId, owned]);
  if ((!chat && !valueOf(topic)) || (privateChat && !ready) || owned) return null;
  return children;
}
