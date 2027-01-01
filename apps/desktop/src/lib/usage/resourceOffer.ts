import { i18n } from '@/i18n/runtime'

/** Editions can register a product name. The public shell also works without that catalog. */
export function resourceOfferLabel(): string {
  const label: unknown = i18n.getResource(i18n.language, 'resourceOffer', 'label')
  return typeof label === 'string' && label.trim() ? label : i18n.t('capacity.otherPlan', { ns: 'messaging' })
}
