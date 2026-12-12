import { useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { Avatar } from '@/components/Avatar';
import { useAvatarIdentity } from '@/lib/avatarIdentity';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';

/** Scheduled agents use the same identity and avatar as their conversation. */
export const AutomationAgentAvatar = observer(function AutomationAgentAvatar({ sessionId }: { sessionId: string | undefined }) {
  useEffect(() => sessionAgentBindings.start(), []);
  const owner = sessionId && sessionAgentBindings.bindingFor(sessionId)?.agentUserId;
  const identity = useAvatarIdentity(owner ?? '');
  return identity ? <Avatar name="" seed={identity.id} avatarUrl={identity.avatar} isAgent size={16} /> : null;
});
