import { Capacitor } from '@capacitor/core'
import type { Session } from '@supabase/supabase-js'
import type { ListedPageSignIn, PageSpace } from '../../../shared/account-process-mode'
import { androidPushReleaseEntry, iosPushReleaseEntry, phoneSignInsEntry } from '@/platform/mobileRuntimeRegistry'
import { phoneSignInSecrets } from '../supabase'
import { rendererLogger } from '../log'
import { accountEmail } from '@gugu/core/shared/accountEmail'
import { displayPhone } from '@gugu/core/shared/displayPhone'
import { releasePhoneHost } from './phoneHostAuth'

/**
 * @@@phone-sign-ins - the phone keeps every signed-in account's sign-in, as the desktop window does
 * (electron/account-process/page-sign-ins.ts), so a switch (sessionCoordinator.switchAccount) signs no one out. Tokens
 * are in the native auth storage, one key per account; what the switcher lists (email, personal or which organization)
 * is kept apart, so listing reads no token. No account process runs here: one whose kept sign-in no longer renews is
 * signed in again by the person, and only the account shown gets pushes and runs the phone's agent (`leave`).
 */
const INDEX = 'gugu.phoneSignIns.v1'
/** `email` is there once a sign-in is kept; a space can be said before that. */
type Row = { email?: string | null; phone?: string; space?: PageSpace }
const log = rendererLogger('accounts/phone-sign-ins')

const rows = (): Record<string, Row> => JSON.parse(localStorage.getItem(INDEX) ?? '{}') as Record<string, Row>
const save = (next: Record<string, Row>): void => localStorage.setItem(INDEX, JSON.stringify(next))

async function keep(session: Session): Promise<void> {
  const id = session.user.id
  await phoneSignInSecrets.write(id, JSON.stringify({ access_token: session.access_token, refresh_token: session.refresh_token }))
  const next = rows()
  const email = accountEmail(session.user.email) || null
  // An account with no email is told apart by its number, masked before it is written here.
  next[id] = { ...next[id], email, phone: !email && session.user.phone ? displayPhone(session.user.phone, true) : undefined }
  save(next)
}

export const phonePageSignIns = {
  keep,
  async forget(accountId: string): Promise<void> {
    await phoneSignInSecrets.remove(accountId)
    const next = rows()
    delete next[accountId]
    save(next)
  },
  async list(): Promise<ListedPageSignIn[]> {
    return Object.entries(rows()).flatMap(([accountId, row]) => row.email === undefined ? []
      : [{ accountId, email: row.email, ...(row.phone ? { phone: row.phone } : {}), space: row.space ?? null }])
  },
  async describe(accountId: string, space: PageSpace): Promise<void> {
    const next = rows()
    next[accountId] = { ...next[accountId], space }
    save(next)
  },
  async open(accountId: string): Promise<{ access_token: string; refresh_token: string } | null> {
    const kept = await phoneSignInSecrets.get(accountId)
    return kept === null ? null : JSON.parse(kept) as { access_token: string; refresh_token: string }
  },
  async renew(): Promise<never> {
    throw new Error('A phone runs no account process that could grant a fresh sign-in')
  },
  /**
   * The account shown is being left for another, its sign-in staying: its push registration goes (the next account
   * registers this device) and the agent host lets go of it. ❌ The sign-out cleanup: it ends the login for good.
   */
  async leave(session: Session): Promise<void> {
    await keep(session)
    const release = Capacitor.getPlatform() === 'ios' ? iosPushReleaseEntry : androidPushReleaseEntry
    // A registration that could not be removed does not hold the switch: the next account's takes this device's token.
    await release.get()().catch((error: unknown) => log.error({ error: String(error) }, 'the account left could not release its push registration'))
    await releasePhoneHost(session.user.id, keep)
  },
}
phoneSignInsEntry.register(phonePageSignIns)
