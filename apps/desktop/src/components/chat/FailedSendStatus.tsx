import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { messageForUser } from '@/lib/userFacingError'

function failureButtonTypography(mobile: boolean) {
  return mobile
    ? { fontSize: '.75rem', lineHeight: '1rem', fontWeight: 500 }
    : { fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)' }
}

/** Shared failed-message disclosure, including the existing touch menu. */
export function FailedSendStatus({ reason, label, onRetry, onDiscard }: {
  reason?: string | null; label?: string; onRetry?: () => void; onDiscard?: () => void
}) {
  const { t } = useTranslation('messaging')
  const [open, setOpen] = useState(false)
  const mobile = useMobileShell()
  const failureReason = messageForUser(reason ?? '')
  const run = (action: () => void) => { setOpen(false); action() }
  return <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
    <DropdownMenu.Trigger type="button" data-testid="message-send-failed" aria-label={t('message.sendStatus.failedHint')}
      title={failureReason || undefined} className="gg-pressable"
      style={{ display: 'inline-flex', alignItems: 'center', flexDirection: mobile ? 'column' : undefined, justifyContent: mobile ? 'center' : undefined, gap: mobile ? 2 : 4, border: 'none', cursor: 'pointer',
        background: 'transparent', padding: mobile ? '4px 6px' : '1px 4px',
        minHeight: mobile ? 44 : undefined, minWidth: 0, borderRadius: mobile ? 16 : 'var(--radius-control)', flexShrink: mobile ? 1 : 0,
        color: 'var(--danger-fg)', ...failureButtonTypography(mobile), whiteSpace: 'nowrap', maxWidth: '100%' }}>
      <svg width={mobile ? 16 : 13} height={mobile ? 16 : 13} viewBox="0 0 15 15" fill="none" style={{ display: 'block', flexShrink: 0 }}>
        <circle cx="7.5" cy="7.5" r="6" stroke="var(--danger)" strokeWidth="1.5" />
        <path d="M7.5 4.2v3.6" stroke="var(--danger)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="7.5" cy="10.8" r=".8" fill="var(--danger)" />
      </svg>
      <span className="overflow-hidden text-ellipsis">{label ?? t('message.sendStatus.failed')}</span>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content data-testid="message-send-failed-menu" aria-label={t('message.sendStatus.failedActions')}
      side="top" align="end" sideOffset={4}
      style={mobile ? { maxWidth: 'calc(100vw - 24px)' } : undefined}>
      {failureReason && <div className="max-w-72 break-words px-3 py-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{failureReason}</div>}
      {onRetry && <MenuItem render={<button type="button" />} nativeButton data-testid="message-send-retry"
        onClick={() => run(onRetry)}>{t('message.sendStatus.resend')}</MenuItem>}
      {onDiscard && <MenuItem render={<button type="button" />} nativeButton data-testid="message-send-discard" danger
        onClick={() => run(onDiscard)}>{t('common.discard')}</MenuItem>}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}
