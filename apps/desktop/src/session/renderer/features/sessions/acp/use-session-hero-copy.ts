import { useTranslation } from 'react-i18next';
import { agentNamingUntil } from '@gugu/core/shared/agentDefaultName';
import { serverNow } from '@gugu/core/shared/serverClock';
import { useDeadlineClock } from '@/hooks/useDeadlineClock';
import type { Session } from '@shared/core/sessions/sessions';
import type { ThreadWelcomeCopy } from '@renderer/lib/ui/assistant-ui/thread-welcome';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** Offer naming guidance only while the agent's own title is still being generated. */
export function useSessionHeroCopy(session: Pick<Session, 'title' | 'providerId' | 'createdAt'> | undefined): ThreadWelcomeCopy {
  const { translate } = useSessionMessages();
  const { t } = useTranslation('messaging');
  const deadline = session ? agentNamingUntil(session.title, session.providerId, session.createdAt, serverNow()) : null;
  useDeadlineClock(deadline);
  if (deadline === null) return { emptyCaption: t('chatArea.noMessages') };
  return { title: translate('chat.heroNewAgent'), description: translate('chat.heroNewAgentHint') };
}
