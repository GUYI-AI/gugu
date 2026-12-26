import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { edition } from '@gugu/edition/renderer'
import type { SpaceDialogRequest } from '@gugu/edition-api/contract/renderer'
import { IconButton } from '@/components/ui/IconButton'
import { useBackLayer } from '@/components/ui/sheetStack'
import { Dialog } from '@/components/ui/Dialog'
import { useUiPopupZIndex } from '@gugu/session-ui/react/primitives'
import { X } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import type { Space } from '@/features/accounts/spaces'
import { LoginPage } from '@/pages/LoginPage'

export type SpaceDialog = Exclude<SpaceDialogRequest, { kind: 'sign-in' }> | { kind: 'sign-in'; space: Space }
  | { kind: 'another' }

/**
 * What the space rows open (@@@me-spaces): signing an account in again or another one, and what the edition offers to
 * create or join. Each signs in a new identity the way the sign-in pages do (sessionCoordinator's interactive sign-in), so the
 * account shown before stays signed in, kept for a switch back; the dialog closes once another account shows.
 */
export function MeSpaceDialogs({ dialog, onClose }: { dialog: SpaceDialog; onClose: () => void }) {
  const { user } = useAuth()
  const shownAtOpen = useRef(user?.id ?? null)
  const [personal, setPersonal] = useState(dialog.kind === 'sign-in' && dialog.space.kind === 'personal')
  useEffect(() => { if (user && user.id !== shownAtOpen.current) onClose() }, [user, onClose])
  const EditionDialog = edition.me.SpaceDialog
  if (dialog.kind === 'another' || personal || !EditionDialog) return <PersonalSignIn onClose={onClose} />
  return <EditionDialog request={dialog} onPersonal={() => setPersonal(true)} onClose={onClose} />
}

/**
 * A personal account signs in on the sign-in page, over the window: the account shown stays signed in underneath. It is
 * a dialog of its own, so it covers the window from wherever it was opened (a settings page scrolls, and holds whatever
 * is fixed inside it).
 */
function PersonalSignIn({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('main')
  // Android Back closes this page, not the one under it.
  useBackLayer(onClose)
  const zIndex = useUiPopupZIndex('var(--z-modal)')
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Popup className="gg-me-sign-in-again" style={{ zIndex }} data-testid="me-personal-sign-in">
        <Dialog.Title className="sr-only">{t('shell.spaceSignInAnother')}</Dialog.Title>
        <IconButton className="gg-me-sign-in-again-close" aria-label={t('shell.spaceSignInClose')} onClick={onClose}><X size={18} /></IconButton>
        <LoginPage overWindow />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
