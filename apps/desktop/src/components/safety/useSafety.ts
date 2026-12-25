import { useTranslation } from 'react-i18next'
import { ShieldAlert, type IconComponent } from '@/lib/icons'
import { openReport, useIpRegion } from '@/lib/safety'

export type SafetyAction = { key: 'report'; label: string; icon: IconComponent; onClick: () => void }

/** What a page about someone else offers: report them. Each page draws it as its own kind of button. */
export function useReportAction(person: { id: string; name: string }, isAgent: boolean): SafetyAction {
  const { t } = useTranslation('messaging')
  return { key: 'report', label: t('safety.report'), icon: ShieldAlert,
    onClick: () => openReport({ kind: 'user', id: person.id, name: person.name, ...(isAgent ? { agent: true } : {}) }) }
}

/** A person's IP region as a row of a card's fields; nothing where the backend has none. */
export function useIpRegionField(userId: string | null | undefined): { label: string; value: string } | null {
  const { t } = useTranslation('messaging')
  const value = useIpRegion(userId)
  return value ? { label: t('safety.ipRegion'), value } : null
}
