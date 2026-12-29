import { readMobileShell } from '@/hooks/useMobileShell'
import { notify } from '../notices'
import { COPY_CONFIRMATION_MS } from '@gugu/session-shared/copy-confirmation'

/** Menus disappear after copying; persistent copy buttons use their own checkmark. */
export function notifyCopied(title: string): void {
  notify({ title, tier: 'success', ...(readMobileShell() ? {
    key: 'clipboard-copy', duration: COPY_CONFIRMATION_MS,
  } : {}) })
}
