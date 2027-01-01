// 「云电脑」首页:我的那一台此刻怎么样,或者还没有。
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { ChevronRight } from '@/lib/icons'
import type { CloudComputerPeriod, MyCloudComputer } from '@/lib/billing/myCloudComputer'
import { offersComputerPurchase, usePendingComputer } from '@/lib/billing/cloudComputerCheckout'
import { computerRefusal } from '@/lib/billing/cloudComputerOrder'
import { daysLeft, expiresSoon, hoursNearlyUsed, type CloudComputerData } from './data'
import { trialOffer } from './entry'
import { CloudArt, Page } from './parts'
import { day, moment, tenth, usePlanWords } from './words'

type Tone = 'ok' | 'idle' | 'warn' | 'danger'

const DOT: Record<Tone, string> = { ok: 'bg-[var(--ok)]', idle: 'bg-[var(--muted-fg)]', warn: 'bg-[var(--warn)]', danger: 'bg-[var(--danger)]' }

function useStatusLine({ billing, snapshot, view, usage }: CloudComputerData): { text: string; tone: Tone } | null {
  const { t } = useTranslation('cloudComputers')
  switch (view.kind) {
    case 'none': return null
    case 'paying': return { text: t('status.paying'), tone: 'idle' }
    case 'refunding': return { text: t('status.refunding'), tone: 'danger' }
    case 'spare': return { text: t('status.spare', { count: daysLeft(billing.mine) ?? 0 }), tone: 'warn' }
    case 'delivering': {
      if (view.failed) return { text: t('status.failed'), tone: 'danger' }
      const step = t(`steps.${snapshot.progress?.step ?? 'machine'}.title`)
      const percent = snapshot.progress?.percent
      return { text: t('status.delivering', { step: percent == null ? step : `${step} ${percent}%` }), tone: 'idle' }
    }
    case 'computer': return computerStatus(t, billing.mine, usage, view)
  }
}

const POWER = { awake: { key: 'status.on', tone: 'ok' }, asleep: { key: 'status.asleep', tone: 'idle' }, waking: { key: 'status.waking', tone: 'idle' } } as const

/** 一台交付过的:先说挡在前面的事,再说快到头的,都没有才说醒没醒。 */
function computerStatus(
  t: TFunction<'cloudComputers'>,
  period: CloudComputerPeriod | null,
  usage: CloudComputerData['usage'],
  { trouble, power }: Extract<CloudComputerData['view'], { kind: 'computer' }>,
): { text: string; tone: Tone } {
  if (trouble === 'gone' && period?.trial) {
    return { text: period.filesUntil ? t('status.trialEndedKept', { date: day(period.filesUntil) }) : t('status.trialEnded'), tone: 'danger' }
  }
  if (trouble === 'gone') {
    return { text: period?.filesUntil ? t('status.goneKept', { date: day(period.filesUntil) }) : t('status.gone'), tone: 'danger' }
  }
  if (trouble) return { text: t(`status.${trouble}`), tone: 'danger' }
  if (period?.trial && period.endsAt) return { text: t('status.trial', { when: moment(period.endsAt) }), tone: 'idle' }
  if (expiresSoon(period)) return { text: t('status.expiresIn', { count: daysLeft(period) ?? 0 }), tone: 'warn' }
  if (usage && usage.overageHours > 0) return { text: t('status.overage'), tone: 'warn' }
  if (hoursNearlyUsed(usage)) return { text: t('status.hoursLeft', { hours: tenth(usage!.remainingHours) }), tone: 'warn' }
  return { text: t(POWER[power].key), tone: POWER[power].tone }
}

/** 还没有:能试的个人账号,先说试完多少钱。 */
function Empty({ billing }: { billing: MyCloudComputer }) {
  const { t } = useTranslation('cloudComputers')
  const trial = trialOffer(billing)
  const offer = billing.ownerKind === 'personal' && offersComputerPurchase(billing) ? billing.onSale.find((one) => one.planId === trial?.planId) : undefined
  return (
    <div className="flex flex-col items-center gap-2 pt-24 text-center">
      <CloudArt size="empty" />
      <div className="mt-3 text-[length:var(--font-title)] font-semibold">{t('emptyTitle')}</div>
      <div className="text-[var(--text-secondary)]">{t('emptyBody')}</div>
      {trial && offer && <div className="text-[var(--text-secondary)]">{t('emptyBodyTrial', { hours: trial.hours, price: offer.price, days: offer.periodDays })}</div>}
    </div>
  )
}

export function ListPage({ data, onBuy, onOpen }: { data: CloudComputerData; onBuy: () => void; onOpen: () => void }) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const { billing, view } = data
  const status = useStatusLine(data)
  const pending = usePendingComputer()
  const shared = billing.ownerKind === 'shared'
  const trial = trialOffer(billing)
  // 试用中、试用完了都可以买:付了就从那一刻起算。
  const open = view.kind === 'none' || view.kind === 'refunding' || !!billing.mine?.trial
  const canBuy = pending || (!!trial && open) || (offersComputerPurchase(billing) && (shared || open))
  const reason = computerRefusal(billing.purchaseBlocked)
  const planId = view.kind === 'none' ? null : view.planId
  const spec = billing.mine && billing.mine.planId === planId ? billing.mine : billing.onSale.find((offer) => offer.planId === planId)
  return (
    <Page title={t('mine')} side={canBuy && <Button variant="primary" onClick={onBuy} data-testid="cloud-computer-buy">{t(pending ? 'checkout.resume' : trial ? 'tryIt' : shared ? 'checkout.sharedBuy' : 'buy')}</Button>}>
      {reason && <p role="status" className="mb-4 text-[var(--text-secondary)]">{t(`checkout.errors.${reason}`)}</p>}
      {planId && status ? (
        <SettingsGroup>
          <SettingsRow
            data-testid="cloud-computer-row"
            onClick={onOpen}
            leading={<CloudArt size="row" />}
            title={(
              <span className="flex flex-wrap items-center gap-x-2">
                {t('title')}
                <span className="flex items-center gap-2 font-normal text-[var(--text-secondary)]">
                  <span className={`size-[7px] rounded-full ${DOT[status.tone]}`} aria-hidden />{status.text}
                </span>
              </span>
            )}
            description={spec ? `${words.name(planId)} · ${words.spec(spec)}` : words.name(planId)}
            control={<ChevronRight className="size-4 text-[var(--muted-fg)]" aria-hidden />}
          />
        </SettingsGroup>
      ) : (
        <Empty billing={billing} />
      )}
    </Page>
  )
}
