import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { edition } from '@gugu/edition/renderer'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { useAuth } from '@/store/auth'
import { useToast } from '@/components/toastContext'
import { spaces, useSpaces, type Space } from '@/features/accounts/spaces'
import { onAnotherServer } from '@/lib/account/pageSignInServer'

/** What a row whose sign-in is over says; null for one that signs in. */
export function useEndedSpaceWords(): (space: Space) => string | null {
  const { t } = useTranslation('main')
  return space => space.disabled ? t('shell.spaceDisabled', { kind: t(edition.settings.organizationLabelKey) })
    : space.signedOut ? t('shell.spaceSignInAgain') : null
}

/** Every account signed in here, each with the words its row says. */
export function useSpaceRows(shownId: string | null): { space: Space; title: string; subtitle: string | null; elsewhere: boolean }[] {
  const { t } = useTranslation('main')
  const ended = useEndedSpaceWords()
  const all = useSpaces(shownId)
  const personalCount = all.filter(space => space.kind === 'personal').length
  return all.map(space => {
    const elsewhere = onAnotherServer(space)
    // Several personal accounts here: each says which one by its email. One on another server says which server,
    // first: a narrow row cuts the end off.
    const what = ended(space) ?? (space.kind === 'organization' ? t(edition.settings.organizationLabelKey) : personalCount > 1 ? space.email : null)
    const where = !elsewhere ? null : space.server ? new URL(space.server).host : t('shell.spaceOfficial')
    return {
      space, elsewhere,
      title: space.kind === 'personal' ? t('shell.spacePersonal') : space.name ?? space.email ?? '',
      subtitle: where === null ? what : [where, space.kind === 'personal' ? what : ended(space)].filter(Boolean).join(' · '),
    }
  })
}

/** The other accounts' rows (my menu; the phone's 「我的」). */
export function useOtherSpaces(shownId: string | null) {
  return useSpaceRows(shownId).filter(row => row.space.accountId !== shownId)
}

/** A click on a space's row: it is shown, or signed in again when this device no longer can. */
export function useSpaceSwitch(onSignInAgain: (space: Space) => void): (space: Space, reviewed?: number | null) => void {
  const { user } = useAuth()
  const { t } = useTranslation('main')
  const { toast } = useToast()
  return (space, reviewed) => {
    if (space.accountId === user?.id) return
    // One on another server is moved to first: signing in here would sign it in on this one.
    if (space.signedOut && !onAnotherServer(space)) { onSignInAgain(space); return }
    // What needs the person again is the account whose sign-in was used: for a space entered through another, that one.
    const used = () => spaces.getSnapshot().find(row => row.accountId === space.through?.accountId) ?? space
    const switching = reviewed === undefined ? spaces.switchTo(space.accountId) : spaces.switchTo(space.accountId, reviewed)
    switching.then(result => { if (result === 'needs-sign-in') onSignInAgain(used()) }, (error: unknown) => {
      rendererLogger('actions/MeMenu').error({ error }, 'account switch failed')
      toast(t('shell.spaceSwitchFailed'), 'error', messageForUser(error))
    })
  }
}

/** The shown account says what it is, for its row while another is shown. */
export function useDescribeShownSpace(shownId: string | null) {
  const space = edition.me.useShownSpace()
  const { user } = useAuth()
  const ready = user && !user.identityPending ? user.id : null
  const avatarUrl = space?.kind === 'personal' ? user?.avatarUrl : undefined
  useEffect(() => {
    if (shownId && shownId === ready && space) spaces.describe(shownId, { ...space, avatarUrl })
  }, [shownId, ready, space, avatarUrl])
}
