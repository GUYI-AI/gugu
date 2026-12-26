// 付过的时间还没用完就删了:可以免费重开一台空的。
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { provisionCloudComputer } from '@/lib/billing/myCloudComputer'
import { daysLeft, type CloudComputerData } from './data'
import { Hero, Page } from './parts'
import { day, tenth, useAction, usePlanWords } from './words'

export function SparePage({ data, onBack }: { data: CloudComputerData; onBack: () => void }) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const { busy, run } = useAction()
  const { billing, usage } = data
  const period = billing.mine
  if (!period?.endsAt) return null
  const date = day(period.endsAt)
  return (
    <Page back={onBack} title={t('title')}
      foot={<Button variant="primary" disabled={busy} onClick={() => run(() => provisionCloudComputer(period.planId))}>{t('spare.reopen')}</Button>}>
      <Hero title={t('spare.title')} description={t('spare.sub', { date, count: daysLeft(period) ?? 0 })} />
      <SettingsGroup title={t('spare.period')}>
        {usage && <SettingsRow title={t('spare.hoursLeft')} description={t('spare.hours', { hours: tenth(usage.remainingHours) })} />}
        <SettingsRow title={t('spare.expires', { date })} description={t('spare.expiresAnyway')} />
      </SettingsGroup>
      <SettingsGroup title={t('spare.after')}>
        <SettingsRow title={t('spare.empty')} description={`${words.name(period.planId)} · ${words.spec(period)}`} />
        <SettingsRow title={t('spare.oldGone')} description={t('spare.oldDeleted')} />
      </SettingsGroup>
    </Page>
  )
}
