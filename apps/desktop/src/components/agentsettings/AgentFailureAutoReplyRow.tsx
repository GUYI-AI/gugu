import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { contactsService } from '../../lib/contacts'
import { agentFailureAutoReply } from '../../lib/contactsReplicas'
import { rendererLogger } from '../../lib/log'
import { refreshFailure, stalledRetry, useReplica, valueOf } from '../../lib/replica'
import { SettingsRow } from '../settings/SettingsPrimitives'
import { Switch } from '../ui/Switch'
import { Unknown } from '../ui/Unknown'
import './AgentManageRow.css'

const log = rendererLogger('agents/failure-auto-reply')

/** The owner's switch: when the agent cannot reply (no quota, a model or harness failure), it tells whoever asked. */
export function AgentFailureAutoReplyRow({ agent }: { agent: ContactUser }) {
  const { t } = useTranslation('agents')
  const reading = useReplica(agentFailureAutoReply, [agent.id])
  const on = valueOf(reading)
  const stalled = stalledRetry(reading)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const change = async (next: boolean) => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      await contactsService.setAgentFailureAutoReply(agent.id, next)
      agentFailureAutoReply.set([agent.id], next)
    } catch (error) { log.error({ error }, 'set failure auto-reply failed'); setFailed(true) }
    finally { setBusy(false) }
  }
  return <SettingsRow className="gg-agent-manage-row" data-testid="agent-profile-failure-auto-reply" title={t('settings.profile.failureAutoReply')}
    description={failed || refreshFailure(reading) ? <span role="alert">{t('settings.profile.failureAutoReplyFailed')}</span> : t('settings.profile.failureAutoReplyHint')}
    control={stalled ? <Unknown stalled={stalled} /> : <Switch checked={on === true} disabled={busy || on === undefined} aria-label={t('settings.profile.failureAutoReply')} onCheckedChange={(next) => void change(next)} />} />
}
