import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { edition } from '@gugu/edition/renderer'
import type { SpaceDialogRequest } from '@gugu/edition-api/contract/renderer'
import { IconButton } from '@/components/ui/IconButton'
import { useBackLayer } from '@/components/ui/sheetStack'
import { useMobileShell } from '@/hooks/useMobileShell'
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
  const Dialog = edition.me.SpaceDialog
  if (dialog.kind === 'another' || personal || !Dialog) return <PersonalSignIn onClose={onClose} />
  return <Dialog request={dialog} onPersonal={() => setPersonal(true)} onClose={onClose} />
}

/** A personal account signs in on the sign-in page, over the window: the account shown stays signed in underneath. */
function PersonalSignIn({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('main')
  // Android Back closes this page, not the one under it.
  useBackLayer(onClose, useMobileShell())
  return <div className="gg-me-sign-in-again" data-testid="me-personal-sign-in">
    <IconButton className="gg-me-sign-in-again-close" aria-label={t('shell.spaceSignInClose')} onClick={onClose}><X size={18} /></IconButton>
    <LoginPage overWindow />
  </div>
}
