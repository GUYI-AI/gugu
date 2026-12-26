import { useTranslation } from 'react-i18next'
import { ArrowUpRight, AtSign } from '@/lib/icons'
import { ProfileCardAction } from './contacts/ProfileCardAction'
import '@/i18n/registerAgentsCatalog'

/** An agent's profile card only: a running pill is already @ on click, and its preview's top line opens the session. */
export function AgentCardActions({ onMention, onOpenSession }: { onMention?: () => void; onOpenSession?: () => void }) {
  const { t } = useTranslation('agents')
  return <>
    {onMention && <ProfileCardAction stacked testId="agent-card-mention" icon={AtSign} label={t('cardActions.mention')} onClick={onMention} />}
    {onOpenSession && <ProfileCardAction stacked testId="agent-card-open-session" icon={ArrowUpRight} label={t('cardActions.openSession')} title={t('cardActions.openSessionTitle')} onClick={onOpenSession} />}
  </>
}
