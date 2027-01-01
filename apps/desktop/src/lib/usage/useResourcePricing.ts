import { useTranslation } from 'react-i18next'
import { sitePage } from '@gugu/core/shared/siteOrigin'
import { useMobileShell } from '@/hooks/useMobileShell'
import { billingLinksAvailable } from '../appLinks'
import { useAccountCanPurchase } from '../billing/purchaseFact'
import { useCapability } from '../installationCapabilities'

/** No commercial destinations on either phone platform, or where billing isn't offered. */
export function useResourcePricing() {
  const { i18n } = useTranslation()
  const mobile = useMobileShell()
  const billing = useCapability('billing')
  const canBuy = useAccountCanPurchase()
  return !mobile && billing && canBuy && billingLinksAvailable()
    ? sitePage(i18n.language.startsWith('zh') ? 'zh/pricing' : 'en/pricing') : null
}
