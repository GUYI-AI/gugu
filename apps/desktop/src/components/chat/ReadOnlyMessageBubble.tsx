import { type ReactNode } from 'react';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { parseComposerCard } from '@gugu/core/shared/ui/agentCardModels';
import { Avatar } from '../Avatar';
import { buildBubbleStyle } from './messageBubbleStyle';
import './read-only-message-bubble.css';

/**
 * Shared frame of read-only evidence (avatar, sender, time, bubble); no IM actions, write watermark or runtime
 * subscription. What the message says is the host's: a chat message brings the chat's own MessageBody.
 */
export function ReadOnlyMessageBubble({ message, mobile, sender, timestamp, children }: {
  message: MessageItem; mobile: boolean;
  sender: { display_name: string; avatar?: string | null; type?: string };
  timestamp?: ReactNode;
  children: ReactNode;
}) {
  // An Agent card is a surface of its own, ❌ wrapped in a second bubble (as in the chat).
  const card = message.content_type === 'card' && !!parseComposerCard(message.content);
  return <div data-read-only-bubble="true" data-message-id={message.id} data-mobile={mobile || undefined} data-own={message.is_mine || undefined} className="read-only-bubble">
    <Avatar seed={message.sender_user_id ?? undefined} name={sender.display_name} avatarUrl={sender.avatar} size="sm" isAgent={sender.type !== 'human'} />
    <div className="read-only-bubble__column">
      <div data-message-sender-name="true" className="read-only-bubble__who">{sender.display_name}{timestamp}</div>
      <div className={card ? 'max-w-[100cqw]' : undefined} style={card ? undefined : buildBubbleStyle(message.is_mine, !!message.is_whisper, mobile)}>{children}</div>
    </div>
  </div>;
}

