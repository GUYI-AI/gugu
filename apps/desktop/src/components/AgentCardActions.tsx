import { useTranslation } from 'react-i18next'
import { ArrowUpRight } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { Button } from './ui/Button'
import '@/i18n/registerAgentsCatalog'

/** The two affordances depend on different facts. A visible preview does not grant session access. */
export function AgentCardActions({ onMention, onOpenSession, className }: { onMention?: () => void; onOpenSession?: () => void; className?: string }) {
  const { t } = useTranslation('agents')
  if (!onMention && !onOpenSession) return null
  return <div className={cn('grid auto-cols-fr grid-flow-col gap-2', className)} data-agent-card-actions="">
    {onMention && <Button className="min-w-0 gap-1 whitespace-normal px-1" size="lg" variant="primary" onClick={onMention}>{t('cardActions.mention')}</Button>}
    {onOpenSession && <Button className="min-w-0 gap-1 whitespace-normal px-1" size="lg" variant={onMention ? 'secondary' : 'primary'} onClick={onOpenSession}>
      <ArrowUpRight size={14} aria-hidden />{t('cardActions.openSession')}
    </Button>}
  </div>
}
