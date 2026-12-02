import { useTranslation } from 'react-i18next'

export function AgentCardGroupHint({ engine, className }: { engine: string; className: string }) {
  const { t } = useTranslation('messaging')
  return (
    <p className={className} data-testid="agent-card-group-hint">
      {t('message.agentCard.groupDestination', { engine })}
    </p>
  )
}
