import { useTranslation } from 'react-i18next'
import { useReplica, valueOf } from '@/lib/replica'
import { ipRegion } from '@/lib/safety/safety'
import '@/i18n/registerSafetyCatalog'

/** A person's IP region and its label, for an account page's line; null draws no line (the server gives none). */
export function useIpRegion(userId: string | null): { label: string; value: string } | null {
  const { t } = useTranslation('safety')
  const value = valueOf(useReplica(ipRegion, userId ? [userId] : null))
  return value ? { label: t('ipRegion'), value } : null
}
