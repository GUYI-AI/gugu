import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { i18n } from '@/i18n'

/**
 * What people are told when a folder rule of the chat refuses a file sent there: the rule author's message, or the
 * statement itself (the server's JSON details). null: the error is not that refusal.
 */
export function folderRuleSendRefusal(error: unknown): string | null {
  if (!(error instanceof AttachmentsError) || error.code !== 'workspace_rule_denied') return null
  let said = ''
  try {
    const detail = JSON.parse(error.details ?? '') as { message?: unknown; rule?: unknown }
    said = String(detail.message ?? detail.rule ?? '')
  } catch { /* said stays empty: the sentence still says a rule refused */ }
  return i18n.t('composer.failureReason.folderRule', { ns: 'messaging', said })
}
