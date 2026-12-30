import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { edition } from '@gugu/edition/renderer'
import type { SpaceDialogRequest } from '@gugu/edition-api/contract/renderer'
import { AskSheet, AskText } from '@/components/ui/Ask'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { useBackLayer } from '@/components/ui/sheetStack'
import { Dialog } from '@/components/ui/Dialog'
import { X } from '@/lib/icons'
import { platform } from '@/platform'
import { rendererLogger } from '@/lib/log'
import { useAuth } from '@/store/auth'
import { spaces, type Space } from '@/features/accounts/spaces'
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
  if (dialog.kind === 'sign-in' && dialog.space.disabled) return <DisabledSpace space={dialog.space} onClose={onClose} />
  if (dialog.kind === 'another' || personal || !EditionDialog) return <PersonalSignIn onClose={onClose} />
  // Only the row being signed in again: another address typed on the same page is another account.
  const markDisabled = (address: string) => {
    if (dialog.kind !== 'sign-in' || dialog.space.address?.toLowerCase() !== address.trim().toLowerCase()) return
    const { accountId } = dialog.space
    void platform.lostPageSignIn?.(accountId, true).then(() => spaces.refresh())
      .catch((error: unknown) => rendererLogger('accounts/spaces').error({ error: String(error) }, 'a disabled account could not be marked on its row'))
  }
  return <EditionDialog request={dialog} onPersonal={() => setPersonal(true)} onClose={onClose} onDisabled={markDisabled} />
}

/** A row whose account is disabled opens this instead of a sign-in: why, and taking it off this device. */
function DisabledSpace({ space, onClose }: { space: Space; onClose: () => void }) {
  const { t } = useTranslation('main')
  const { t: tMessaging } = useTranslation('messaging')
  const [failed, setFailed] = useState(false)
  const words = { kind: t(edition.settings.organizationLabelKey), name: space.name ?? space.address ?? '' }
  const remove = () => {
    setFailed(false)
    void platform.forgetPageSignIn!(space.accountId).then(() => spaces.refresh()).then(onClose, (error: unknown) => {
      rendererLogger('accounts/spaces').error({ error: String(error) }, 'a disabled account could not be removed from this device')
      setFailed(true)
    })
  }
  return <AskSheet onClose={onClose} testId="me-space-disabled" title={t('shell.spaceDisabled', words)} zIndex="var(--z-settings-modal)"
    actions={<>
      <Button onClick={onClose}>{tMessaging('common.cancel')}</Button>
      <Button variant="danger" data-testid="me-space-remove" onClick={remove}>{t('shell.spaceRemove')}</Button>
    </>}>
    <AskText>{t('shell.spaceDisabledHint', words)}</AskText>
    {failed && <AskText tone="danger">{t('shell.spaceRemoveFailed')}</AskText>}
  </AskSheet>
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
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Popup className="gg-me-sign-in-again gg-window-layer" data-testid="me-personal-sign-in">
        <Dialog.Title className="sr-only">{t('shell.spaceSignInAnother')}</Dialog.Title>
        <LoginPage overWindow />
        {/* After the page in the document, or the page's drag strip takes the press on desktop. */}
        <IconButton className="gg-me-sign-in-again-close" aria-label={t('shell.spaceSignInClose')} onClick={onClose}><X size={18} /></IconButton>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
