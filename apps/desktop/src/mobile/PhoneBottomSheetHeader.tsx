import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { IconButton } from '@/components/ui/IconButton'
import { X } from '@/lib/icons'
import { PhoneSheetHandle } from './PhoneSheetHandle'
import './phone-bottom-sheet-header.css'

interface PhoneBottomSheetHeaderProps {
  title: ReactNode
  titleId?: string
  onClose: () => void
  disabled?: boolean
  closeLabel?: string
  leading?: ReactNode
  trailingAction?: { label: string; icon: ReactNode; onClick: () => void }
  /** The 44px head of a compact drawer (tokens.css @@@phone-drawer): grip and title share one row with a round Close. */
  compact?: boolean
  closeButtonProps?: Pick<ComponentProps<typeof IconButton>, 'onPointerDown' | 'onMouseDown'> & { 'data-testid'?: string }
}

/** The first child of a phone bottom sheet. The visible grip and close key share the same dismissal. */
export function PhoneBottomSheetHeader({ title, titleId, onClose, disabled, closeLabel, leading, trailingAction, compact, closeButtonProps }: PhoneBottomSheetHeaderProps) {
  const { t } = useTranslation()
  return (
    <header className="gg-phone-bottom-sheet-header" data-compact={compact || undefined}>
      <PhoneSheetHandle onDismiss={onClose} disabled={disabled} />
      <div className="gg-phone-bottom-sheet-title-row" data-leading={leading ? 'true' : undefined}>
        {leading}
        <h2 id={titleId}>{title}</h2>
        <IconButton className="gg-phone-bottom-sheet-close" aria-label={trailingAction?.label ?? closeLabel ?? t('dialog.close')}
          disabled={disabled} onClick={trailingAction?.onClick ?? onClose} {...(trailingAction ? undefined : closeButtonProps)}>
          {trailingAction?.icon ?? <X size={22} />}
        </IconButton>
      </div>
    </header>
  )
}
