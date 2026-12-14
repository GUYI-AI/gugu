import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { messageForUser } from '@/lib/userFacingError'

/** Shared failed-message disclosure, including the existing touch menu. */
export function FailedSendStatus({ reason, label, onRetry, onDiscard }: {
  reason?: string | null; label?: string; onRetry?: () => void; onDiscard?: () => void
}) {
  const { t } = useTranslation('messaging')
  const [open, setOpen] = useState(false)
  const failureReason = messageForUser(reason ?? '')
  const run = (action: () => void) => { setOpen(false); action() }
  return <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
    <DropdownMenu.Trigger type="button" data-testid="message-send-failed" aria-label={t('message.sendStatus.failedHint')}
      title={failureReason || undefined} className="gg-pressable"
      style={{ display: 'inline-flex', alignItems: 'center', flexDirection: 'var(--failed-send-direction, row)',
        justifyContent: 'var(--failed-send-justify, normal)', gap: 'var(--failed-send-gap, 4px)', border: 'none', cursor: 'pointer',
        background: 'transparent', padding: 'var(--failed-send-padding, 1px 4px)',
        minHeight: 'var(--failed-send-height, auto)', minWidth: 0, borderRadius: 'var(--failed-send-radius, var(--radius-control))',
        flexShrink: 'var(--failed-send-shrink, 0)', color: 'var(--danger-fg)',
        fontSize: 'var(--failed-send-font, var(--font-caption))', lineHeight: 'var(--failed-send-leading, var(--lh-caption))',
        fontWeight: 'var(--failed-send-weight, inherit)', whiteSpace: 'nowrap', maxWidth: '100%' }}>
      <svg width="13" height="13" viewBox="0 0 15 15" fill="none" style={{ display: 'block', flexShrink: 0,
        width: 'var(--failed-send-icon-size, 13px)', height: 'var(--failed-send-icon-size, 13px)' }}>
        <circle cx="7.5" cy="7.5" r="6" stroke="var(--danger)" strokeWidth="1.5" />
        <path d="M7.5 4.2v3.6" stroke="var(--danger)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="7.5" cy="10.8" r=".8" fill="var(--danger)" />
      </svg>
      <span className="overflow-hidden text-ellipsis">{label ?? t('message.sendStatus.failed')}</span>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content data-testid="message-send-failed-menu" aria-label={t('message.sendStatus.failedActions')}
      side="top" align="end" sideOffset={4}>
      {failureReason && <div className="max-w-72 break-words px-3 py-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{failureReason}</div>}
      {onRetry && <MenuItem render={<button type="button" />} nativeButton data-testid="message-send-retry"
        onClick={() => run(onRetry)}>{t('message.sendStatus.resend')}</MenuItem>}
      {onDiscard && <MenuItem render={<button type="button" />} nativeButton data-testid="message-send-discard" danger
        onClick={() => run(onDiscard)}>{t('common.discard')}</MenuItem>}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}
