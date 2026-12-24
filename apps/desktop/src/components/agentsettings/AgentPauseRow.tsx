import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { useContactsStore } from '../../store/contactsContext'
import { rendererLogger } from '../../lib/log'
import { commitManualAgentDesiredStatus } from '../../lib/manualAgentDesiredStatus'
import { SettingsRow } from '../settings/SettingsPrimitives'
import { Switch } from '../ui/Switch'
import './AgentManageRow.css'

export function useAgentPause(agent: ContactWithProfile) {
  const { setAgentDesiredStatus } = useContactsStore()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const paused = agent.desired_status === 'offline'
  const change = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      const next = paused ? 'online' : 'offline'
      await commitManualAgentDesiredStatus(agent, next, () => setAgentDesiredStatus(agent.id, next))
    }
    catch (error) { rendererLogger('agents/pause').error({ error }, 'pause agent failed'); setFailed(true) }
    finally { setBusy(false) }
  }
  return { paused, busy, failed, change }
}

export function AgentPauseRow({ agent }: { agent: ContactWithProfile }) {
  const { t } = useTranslation('agents')
  const { paused, busy, failed, change } = useAgentPause(agent)
  return <SettingsRow className="gg-agent-manage-row" data-testid="agent-profile-pause" title={t('settings.profile.pause')}
    description={failed ? <span role="alert">{t('settings.profile.pauseFailed')}</span> : t('settings.profile.pauseHint')}
    control={<Switch checked={paused} disabled={busy} aria-label={t('settings.profile.pause')} onCheckedChange={() => void change()} />} />
}
