import { useTranslation } from 'react-i18next'
import { ChevronDown } from '@/lib/icons'
import { Avatar } from '../../Avatar'
import { Button } from '../../ui/Button'
import { AgentMenu } from '../AgentMenu'
import { useOwnedAgents } from './channelAgents'

export function ChannelAgentPicker({
  agentId,
  onPick,
  testId,
}: {
  agentId: string | null
  onPick: (agentId: string) => void
  testId?: string
}) {
  const { t } = useTranslation('settings')
  const agents = useOwnedAgents()
  const current = agents.find((agent) => agent.id === agentId) ?? null
  if (agents.length === 0) {
    return <span className="text-[length:var(--font-body)] text-[var(--muted-fg)]">{t('channels.noAgents')}</span>
  }
  return (
    <AgentMenu
      agents={agents}
      checkedId={agentId}
      onPick={(id) => { if (id !== agentId) onPick(id) }}
      label={t('channels.agentLabel')}
      testId={testId}
      trigger={(
        <Button size="sm" variant={current ? 'secondary' : 'primary'} className="max-w-[220px] shrink-0">
          {current ? <Avatar name={current.display_name} avatarUrl={current.avatar} seed={current.id} size="xs" isAgent /> : null}
          <span className="truncate">{current ? current.display_name : t('channels.pickAgent')}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 opacity-60" />
        </Button>
      )}
    />
  )
}
