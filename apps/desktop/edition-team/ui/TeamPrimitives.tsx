/* eslint-disable react-refresh/only-export-components -- panel styling context is shared by the team primitives. */
import { createContext, useContext, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Dialog } from '@gugu/edition-api/components/ui/Dialog'
import { useBackLayer } from '@gugu/edition-api/components/ui/sheetStack'
import { RefreshFailed } from '@gugu/edition-api/components/ui/RefreshFailed'
import { IconButton } from '@gugu/edition-api/components/ui/IconButton'
import { PaneEmptyState } from '@gugu/edition-api/components/ui/PaneEmptyState'
import { LoadingIndicator } from '@gugu/edition-api/lib/loading/LoadingIndicator'
import { Check, Minus, X } from '@gugu/edition-api/lib/icons'
import { UiPortalContainerProvider } from '@gugu/edition-api/session-ui/react/primitives'
import { teamErrorCopy } from './copy'
import { retryOf, type Reading } from '@gugu/edition-api/lib/replica'
import { AwaitingNetwork } from '@gugu/edition-api/components/connection/LinkDown'

export const TeamPanelStyle = createContext(false)

/**
 * A team reading not read yet (a spinner) or unreadable (why in team words, with the reading's own retry); a value is the
 * caller's to draw. Team pages draw this centered in the page, ❌ the one-line ReadingSlot failure of a settings row.
 */
export function TeamReadingState({ reading }: { reading: Reading<unknown> }) {
  const { t } = useTranslation('team')
  const retry = retryOf(reading)
  return <div className="gg-team-state" role={reading.state === 'error' ? 'alert' : 'status'}>
    {reading.state === 'unknown' ? <AwaitingNetwork><LoadingIndicator size="inline" ariaLabel={t('loading')} /></AwaitingNetwork> : <>
      <PaneEmptyState caption={teamErrorCopy(reading.state === 'error' ? reading.error : undefined, t)} />
      {retry ? <Button onClick={retry}>{t('retry')}</Button> : null}
    </>}
  </div>
}

/** One line above data that stays usable: an earlier value is still shown, or, when there never was one, what failed. */
export function TeamReadFailed({ reading }: { reading: Reading<unknown> }) {
  return reading.state === 'error' ? <div className="gg-team-read-failed"><TeamReadingState reading={reading} /></div> : <RefreshFailed reading={reading} />
}

export function TeamDialog({ title, children, actions, onClose, initialFocus, className }: { title: string; children: ReactNode; actions?: ReactNode; onClose: () => void; initialFocus?: RefObject<HTMLElement | null>; className?: string }) {
  const { t } = useTranslation('team')
  const panel = useContext(TeamPanelStyle)
  useBackLayer(onClose)
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal><Dialog.Backdrop className="gg-team-dialog-backdrop" /><Dialog.Viewport className="gg-team-dialog-viewport"><Dialog.Popup className={`gg-team-dialog${panel ? ' gg-team-glass' : ''}${className ? ' ' + className : ''}`} initialFocus={initialFocus}>
      <UiPortalContainerProvider zIndex="var(--z-settings-modal)">
      <div className="gg-team-dialog-heading"><Dialog.Title>{title}</Dialog.Title>
        <IconButton aria-label={t('close')} onClick={onClose}><X size={18} /></IconButton>
      </div>
      <div className="gg-team-dialog-body">{children}</div>
      {actions && <div className="gg-team-dialog-actions">{actions}</div>}
      </UiPortalContainerProvider>
    </Dialog.Popup></Dialog.Viewport></Dialog.Portal>
  </Dialog.Root>
}

export function TeamCheckbox({ checked, onChange, label, disabled = false, indeterminate = false }: { checked: boolean; indeterminate?: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return <Button variant="ghost" className="gg-team-checkbox" role="checkbox" aria-checked={indeterminate ? 'mixed' : checked} aria-label={label}
    disabled={disabled} onClick={() => onChange(!checked)}>
    <span data-checked={checked || indeterminate || undefined}>{indeterminate ? <Minus size={12} /> : checked && <Check size={12} />}</span>
  </Button>
}
