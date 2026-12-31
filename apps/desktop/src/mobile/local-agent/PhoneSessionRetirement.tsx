import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import type { PhoneAgentRetirement } from '@/lib/devices/phoneAgentsOffered'
import { messageForUser } from '@/lib/userFacingError'
import { PhoneAgentRetirementNotice } from './PhoneAgentRetirementNotice'
import { exportPhoneSession } from './phoneSessionExport'

export type PhoneSession = { local: boolean; deviceId: string; sessionId: string; title: string }

/** On a phone agent's conversation: the notice, and saving what was said. */
export function PhoneSessionRetirement({ retirement, ...session }: PhoneSession & { retirement: PhoneAgentRetirement }) {
  const { t } = useTranslation('settings', { keyPrefix: 'devices.phoneActions.retirement' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setBusy(true); setError(null)
    try { await exportPhoneSession({ ...session, me: t('me') }) }
    catch (cause) { setError(messageForUser(cause, { fallback: t('exportFailed'), scope: 'phone/export' })) }
    finally { setBusy(false) }
  }
  return <PhoneAgentRetirementNotice retirement={retirement}>
    <Button variant="secondary" size="sm" data-testid="phone-agent-export" disabled={busy} onClick={() => { void save() }}>{t(busy ? 'exporting' : 'export')}</Button>
    {error && <p role="alert">{error}</p>}
  </PhoneAgentRetirementNotice>
}
