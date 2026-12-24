import { useAgentPause } from './useAgentPause'
import { useTranslation } from 'react-i18next'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { SettingsRow } from '../settings/SettingsPrimitives'
import { Switch } from '../ui/Switch'
import './AgentManageRow.css'

export function AgentPauseRow({ agent }: { agent: ContactWithProfile }) {
  const { t } = useTranslation('agents')
  const { paused, busy, failed, change } = useAgentPause(agent)
  return <SettingsRow className="gg-agent-manage-row" data-testid="agent-profile-pause" title={t('settings.profile.pause')}
    description={failed ? <span role="alert">{t('settings.profile.pauseFailed')}</span> : t('settings.profile.pauseHint')}
    control={<Switch checked={paused} disabled={busy} aria-label={t('settings.profile.pause')} onCheckedChange={() => void change()} />} />
}
