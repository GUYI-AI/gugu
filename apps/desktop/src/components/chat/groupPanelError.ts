import { i18n } from '@/i18n/runtime'
import { messageForUser } from '@/lib/userFacingError'

/** A replica logs its failed read once. Only report an action here, never on every render. */
export function groupPanelError(error: unknown, scope?: string): string {
  return messageForUser(error, { fallback: i18n.t('group.settings.operationFailed', { ns: 'messaging' }), scope })
}
