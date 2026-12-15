import { i18n } from '@/i18n/runtime'
import { transferBudgetFull } from '@gugu/core/cloud/transferBudget'

/** What the person is told of a used-up transfer allowance (`@@@transfer-full`), the one table every entry reads. */
export function transferBudgetText(error: unknown): string | null {
  const full = transferBudgetFull(error)
  return full ? i18n.t(`errors.transferFull.${full.kind}.${full.scope}`, { ns: 'common' }) : null
}
