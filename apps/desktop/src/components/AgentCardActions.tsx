import { useTranslation } from 'react-i18next'
import { ArrowUpRight } from '@/lib/icons'
import { Button } from './ui/Button'
import '@/i18n/registerAgentsCatalog'

/** An agent's profile card only: a running pill is already @ on click, and its preview's top line opens the session. */
export function AgentCardActions({ onMention, onOpenSession }: { onMention?: () => void; onOpenSession?: () => void }) {
  const { t } = useTranslation('agents')
  if (!onMention && !onOpenSession) return null
  return <div className="grid auto-cols-fr grid-flow-col gap-2" data-agent-card-actions="">
    {onMention && <Button className="min-w-0 gap-1 whitespace-normal px-1" size="lg" variant="primary" onClick={onMention}>{t('cardActions.mention')}</Button>}
    {onOpenSession && <Button className="min-w-0 gap-1 whitespace-normal px-1" size="lg" variant={onMention ? 'secondary' : 'primary'} onClick={onOpenSession}>
      <ArrowUpRight size={14} aria-hidden />{t('cardActions.openSession')}
    </Button>}
  </div>
}
