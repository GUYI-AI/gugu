// 选文件夹的地方通到「云电脑」的那一个入口(电脑与手机同一份):此刻该不该给、旁边说什么、手机上怎么过去。
import { useTranslation } from 'react-i18next'
import '@/i18n/registerCloudComputersCatalog'
import { useCloudComputersTab, useMyCloudComputer, type MyCloudComputer } from '@/lib/billing/myCloudComputer'
import { valueOf } from '@/lib/replica'
import { offersComputerPurchase } from '@/lib/billing/cloudComputerCheckout'
import { createSelectStore } from '@/lib/selectStore'
import { UI_EVENTS } from '@/lib/uiEvents'
import { platform } from '@/platform'

/** 此刻能领的试用;拿不出设备标识的端(网页)领不了。 */
export function trialOffer(billing: MyCloudComputer): MyCloudComputer['trial'] {
  return platform.readDeviceClaimHash ? billing.trial : null
}

/** null = 不给入口:没开卖、已经有一台,或这里既领不了也买不了。 */
export function useCloudComputerEntry(): { label: string; hint?: string } | null {
  const { t } = useTranslation('cloudComputers')
  const tab = useCloudComputersTab()
  const billing = valueOf(useMyCloudComputer())
  if (!tab || !billing) return null
  const entry = (hint?: string) => ({ label: t('title'), hint })
  const { mine, onSale } = billing
  if (mine?.state === 'being_delivered') return entry(t('entry.delivering'))
  if (mine?.state === 'expired') return entry(t('entry.expired'))
  if (mine?.state === 'active') return null
  if (trialOffer(billing)) return entry()
  if (!offersComputerPurchase(billing)) return null
  const least = Math.min(...onSale.map((offer) => offer.price))
  return entry(billing.ownerKind === 'shared' ? t('entry.fromCredits', { amount: least }) : t('entry.from', { price: least }))
}

/** 手机的市场开在哪一栏由它自己定;从别处过来要「云电脑」这一栏时,记在这里等它挂上来取。 */
export const wantsCloudComputerArea = createSelectStore(false, { scope: 'account' })

export function openCloudComputerOnPhone(): void {
  wantsCloudComputerArea.set(true)
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'apps' } }))
}
