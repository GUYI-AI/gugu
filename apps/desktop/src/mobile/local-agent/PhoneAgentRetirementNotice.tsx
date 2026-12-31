import '@/i18n/registerSettingsCatalog'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { useLocale } from '@/i18n/useLocale'
import type { PhoneAgentRetirement } from '@/lib/devices/phoneAgentsOffered'
import './phone-agent-retirement.css'

/** Says when phone agents end (or that they have), and what to use instead. */
export function PhoneAgentRetirementNotice({ retirement, children }: { retirement: PhoneAgentRetirement; children?: ReactNode }) {
  const { t } = useTranslation('settings', { keyPrefix: 'devices.phoneActions.retirement' })
  const { resolvedLocale } = useLocale()
  const date = retirement.endsOn && new Intl.DateTimeFormat(resolvedLocale, { year: 'numeric', month: 'long', day: 'numeric' }).format(retirement.endsOn)
  return (
    <div className="gg-phone-retirement" role="status" data-testid="phone-agent-retirement" data-stopped={retirement.stopped || undefined}>
      <p>{retirement.stopped || !date ? t('stopped') : t('ending', { date })}</p>
      {children}
    </div>
  )
}
