import { useTranslation } from 'react-i18next'
import { copyAgentId } from '@renderer/features/sessions/copy-session-id'
import { Archive, Copy, Pause, Play } from '@/lib/icons'
import type { AgentDetails } from '../../lib/agentDetailsBridge'
import { MenuItem } from '../ui/Menu'

/** What the ⋯ of my agent's 详情 does to the agent, the same beside its conversation and on its own page. */
export function AgentPauseItem({ agent, testId }: { agent: AgentDetails; testId: string }) {
  const { t } = useTranslation('agents')
  return (
    <MenuItem icon={agent.paused ? <Play size={16} /> : <Pause size={16} />} data-testid={testId}
      title={agent.paused ? undefined : t('settings.profile.pauseHint')} onClick={agent.setPaused}>
      {t(agent.paused ? 'details.resume' : 'settings.profile.pause')}
    </MenuItem>
  )
}

export function CopyAgentIdItem({ agentId, testId }: { agentId: string; testId: string }) {
  const { t } = useTranslation('agents')
  return <MenuItem icon={<Copy size={16} />} data-testid={testId} onClick={() => void copyAgentId(agentId)}>{t('details.copyAgentId')}</MenuItem>
}

export function ArchiveAgentItem({ agent, testId, onArchived }: { agent: AgentDetails; testId: string; onArchived: () => void }) {
  const { t } = useTranslation('agents')
  return (
    <MenuItem icon={<Archive size={16} />} danger data-testid={testId}
      onClick={() => void agent.archive().then((archived) => { if (archived) onArchived() })}>{t('settings.profile.deleteAgent')}</MenuItem>
  )
}
