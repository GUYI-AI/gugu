import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { ShieldAlert, UserMinus, type IconComponent } from '@/lib/icons'
import { confirmDanger } from '@/lib/confirmDanger'
import { messageForUser } from '@/lib/account/userFacingError'
import { block, openReport, reportReasons, unblock, useIpRegion, useIsBlocked } from '@/lib/safety'
import { useReplica, valueOf } from '@/lib/replica'
import { useToast } from '../toastContext'

export type SafetyAction = { key: 'block' | 'report'; label: string; icon: IconComponent; onClick: () => void }

/** Unblocking, saying so when it did not happen. */
export function useUnblock(): (userId: string) => void {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  return useCallback((userId: string) => {
    unblock(userId).catch((error: unknown) => toast(t('safety.unblockFailed'), 'error', messageForUser(error)))
  }, [t, toast])
}

/**
 * What a page about someone else offers: block or unblock (people only — a block does not reach an agent by itself) and
 * report. Each page draws them as its own kind of button.
 */
export function useSafetyActions(person: { id: string; name: string }, isAgent: boolean): SafetyAction[] {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const blocked = useIsBlocked(person.id)
  const lift = useUnblock()
  // The reasons answer only where the moderation module is on. Without it nothing ends the friendship or refuses a
  // message, so a block would report success and do neither: not offered then. Lifting one is always offered.
  const enforced = !!valueOf(useReplica(reportReasons, []))
  const report: SafetyAction = { key: 'report', label: t('safety.report'), icon: ShieldAlert,
    onClick: () => openReport({ kind: 'user', id: person.id, name: person.name, ...(isAgent ? { agent: true } : {}) }) }
  if (isAgent || !(blocked || enforced)) return [report]
  const confirmBlock = () => void confirmDanger({ title: t('safety.blockTitle', { name: person.name }), description: t('safety.blockDescription'), confirmLabel: t('safety.block') })
    .then(ok => ok ? block(person.id) : undefined)
    .catch((error: unknown) => toast(t('safety.blockFailed'), 'error', messageForUser(error)))
  return [{ key: 'block', label: t(blocked ? 'safety.unblock' : 'safety.block'), icon: UserMinus, onClick: blocked ? () => lift(person.id) : confirmBlock }, report]
}

/** A person's IP region as a row of a card's fields; nothing where the backend has none. */
export function useIpRegionField(userId: string | null | undefined): { label: string; value: string } | null {
  const { t } = useTranslation('messaging')
  const value = useIpRegion(userId)
  return value ? { label: t('safety.ipRegion'), value } : null
}
