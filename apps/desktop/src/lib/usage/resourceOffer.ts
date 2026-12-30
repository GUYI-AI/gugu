import { i18n } from '@/i18n/runtime'

/** An edition can provide the name of its higher-capacity offering. */
export function resourceOfferLabel() {
  return i18n.t('label', { ns: 'resourceOffer', defaultValue: i18n.t('capacity.otherPlan', { ns: 'messaging' }) })
}
