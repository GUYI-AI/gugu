import { useTranslation } from 'react-i18next'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { refreshFailure, retryOf, type Reading } from '@gugu/edition-api/lib/replica'
import type { TeamDirectoryMember } from '../domain/types'

export function ColleaguesFailed({ reading }: { reading: Reading<TeamDirectoryMember[]> }) {
  const { t } = useTranslation('team')
  if (!refreshFailure(reading)) return null
  return <div role="alert" className="flex shrink-0 items-center gap-2 !px-5 !py-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]">
    {t('colleaguesFailed')}
    <Button variant="ghost" size="sm" onClick={retryOf(reading)}>{t('retry')}</Button>
  </div>
}
