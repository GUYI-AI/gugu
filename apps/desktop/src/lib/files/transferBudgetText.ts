import { i18n } from '@/i18n/runtime'
import { transferBudgetFull, transferRefusalCode, TRANSFER_NOT_CONFIGURED } from '@gugu/core/cloud/transferBudget'

/** What the person is told of missing configuration or a used-up transfer allowance (`@@@transfer-full`), the one table every entry reads. */
export function transferBudgetText(error: unknown): string | null {
  const code = transferRefusalCode(error)
  if (code === TRANSFER_NOT_CONFIGURED) return i18n.t('errors.transferNotConfigured', { ns: 'common' })
  const full = transferBudgetFull(code)
  return full ? i18n.t(`errors.transferFull.${full.kind}.${full.scope}`, { ns: 'common' }) : null
}
