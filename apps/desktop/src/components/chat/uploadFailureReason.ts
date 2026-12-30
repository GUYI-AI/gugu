import type { TFunction } from 'i18next'
import { ORIGINAL_CHANGED } from '@gugu/core/cloud/declaredUploads'
import { transferBudgetText } from '../../lib/files/transferBudgetText'

/**
 * What an upload behind a sent message says when it stopped for good (`reason`, a validated sentence or stable code from main or the page): its
 * original changed, the service is unconfigured or an allowance is exhausted.
 */
export function uploadFailureReason(reason: string | undefined, t: TFunction<'messaging'>): string | undefined {
  if (!reason) return undefined
  if (reason === ORIGINAL_CHANGED) return t('attachmentView.uploadOriginalChanged')
  return transferBudgetText(reason) ?? undefined
}
