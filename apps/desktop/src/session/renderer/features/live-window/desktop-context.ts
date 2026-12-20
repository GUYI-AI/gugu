import type { LiveWindowConversation } from '@gugu/core/shared/chat-list/conversation';
import { reaction } from 'mobx';
import { sessionRegistry } from '../sessions/stores/session-registry';

const bound = new WeakSet<LiveWindowConversation>();
export function bindDesktopLiveWindowActivity(conversation: LiveWindowConversation): void {
  if (bound.has(conversation)) return;
  bound.add(conversation);
  const sessionId = conversation.getContext().sessionId;
  conversation.addCleanup(reaction(() => sessionRegistry.get(sessionId)?.sessions.get(sessionId)?.status,
    status => conversation.setOperating(status === 'working' || status === 'needs_user'), { fireImmediately: true }));
}
