// 「云电脑」首页:我的那一台此刻怎么样,或者还没有。
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { ChevronRight } from '@/lib/icons'
import { billingLinksAvailable } from '@/lib/session/appLinks'
import { daysLeft, expiresSoon, hoursNearlyUsed, type CloudComputerData } from './data'
import { CloudArt, Page, day, tenth, usePlanWords } from './parts'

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
    case 'computer': {
      if (view.trouble === 'gone') {
        const kept = billing.mine?.filesUntil
        return { text: kept ? t('status.goneKept', { date: day(kept) }) : t('status.gone'), tone: 'danger' }
      }
      if (view.trouble) return { text: t(`status.${view.trouble}`), tone: 'danger' }
      if (expiresSoon(billing.mine)) return { text: t('status.expiresIn', { count: daysLeft(billing.mine) ?? 0 }), tone: 'warn' }
      if (usage && usage.overageHours > 0) return { text: t('status.overage'), tone: 'warn' }
      if (hoursNearlyUsed(usage)) return { text: t('status.hoursLeft', { hours: tenth(usage!.remainingHours) }), tone: 'warn' }
      return { text: t(view.power === 'awake' ? 'status.on' : view.power === 'waking' ? 'status.waking' : 'status.asleep'), tone: view.power === 'awake' ? 'ok' : 'idle' }
    }
  }
}

export function ListPage({ data, onBuy, onOpen }: { data: CloudComputerData; onBuy: () => void; onOpen: () => void }) {
  const { t } = useTranslation('cloudComputers')
  const words = usePlanWords()
  const { billing, view } = data
  const status = useStatusLine(data)
  const canBuy = billingLinksAvailable() && billing.onSale.length > 0 && (view.kind === 'none' || view.kind === 'refunding')
  const planId = view.kind === 'none' ? null : view.planId
  const spec = billing.mine && billing.mine.planId === planId ? billing.mine : billing.onSale.find((offer) => offer.planId === planId)
  return (
    <Page title={t('mine')} side={canBuy && <Button variant="primary" onClick={onBuy} data-testid="cloud-computer-buy">{t('buy')}</Button>}>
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
        <div className="flex flex-col items-center gap-2 pt-24 text-center">
          <CloudArt size="empty" />
          <div className="mt-3 text-[length:var(--font-title)] font-semibold">{t('emptyTitle')}</div>
          <div className="text-[var(--text-secondary)]">{t('emptyBody')}</div>
        </div>
      )}
    </Page>
  )
}
