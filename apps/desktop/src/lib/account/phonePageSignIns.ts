import { Capacitor } from '@capacitor/core'
import { builtInSupabaseUrl } from '@gugu/core/cloud/config'
import { ownServer } from '@gugu/core/cloud/ownServer'
import type { Session } from '@supabase/supabase-js'
import type { ListedPageSignIn, PageSpace } from '../../../shared/account-process-mode'
import { androidPushReleaseEntry, iosPushReleaseEntry, phoneSignInsEntry } from '@/platform/mobileRuntimeRegistry'
import { phoneSignInSecrets } from '../supabase'
import { rendererLogger } from '../log'
import { accountEmail } from '@gugu/core/shared/accountEmail'
import { releasePhoneHost } from './phoneHostAuth'

/**
 * @@@phone-sign-ins - the phone keeps every signed-in account's sign-in, as the desktop window does
 * (electron/account-process/page-sign-ins.ts), so a switch (sessionCoordinator.switchAccount) signs no one out. Tokens
 * are in the native auth storage, one key per account; what the switcher lists (email, personal or which organization)
 * is kept apart, so listing reads no token. One whose kept sign-in no longer renews is
 * signed in again by the person, and only the account shown gets pushes and runs the phone's agent (`leave`).
 */
const INDEX = 'gugu.phoneSignIns.v1'
/**
 * `email` is there once a sign-in is kept; a space can be said before that. `server`: the self-hosted server the account
 * is on, null the official one; absent only on a row saved before rows said it.
 */
type Row = { email?: string | null; space?: PageSpace; signedOut?: true; disabled?: true; server?: string | null }
const log = rendererLogger('accounts/phone-sign-ins')

const rows = (): Record<string, Row> => JSON.parse(localStorage.getItem(INDEX) ?? '{}') as Record<string, Row>
const save = (next: Record<string, Row>): void => localStorage.setItem(INDEX, JSON.stringify(next))
const here = (): string | null => ownServer()?.url ?? null

/**
 * @@@row-server - A kept sign-in is used with its own server only, so what is listed is that server's accounts. A row
 * saved before rows named their server is placed by who issued its sign-in: a server a person types is reached over
 * HTTPS and names that address; the official one may name an internal one.
 */
function issuingServer(accessToken: string): string | null {
  const { iss } = JSON.parse(atob(accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { iss: string }
  const issuer = new URL(iss), official = builtInSupabaseUrl()
  return issuer.protocol === 'https:' && issuer.origin !== (official && new URL(official).origin) ? issuer.origin : null
}

async function placedRows(): Promise<Record<string, Row>> {
  for (const [accountId, row] of Object.entries(rows())) {
    if (row.server !== undefined) continue
    const kept = await phonePageSignIns.open(accountId)
    const server = kept ? issuingServer(kept.access_token) : null
    // Read again: the list may have changed while the sign-in was read.
    const next = rows()
    if (next[accountId] && next[accountId].server === undefined) save({ ...next, [accountId]: { ...next[accountId], server } })
  }
  return rows()
}

async function keep(session: Session): Promise<void> {
  const id = session.user.id
  await phoneSignInSecrets.write(id, JSON.stringify({ access_token: session.access_token, refresh_token: session.refresh_token }))
  const next = rows()
  next[id] = { space: next[id]?.space, email: accountEmail(session.user.email) || null, server: here() }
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
    const server = here()
    return Object.entries(await placedRows()).flatMap(([accountId, row]) => row.email === undefined || row.server !== server ? [] : [{ accountId, email: row.email, space: row.space ?? null, signedOut: row.signedOut === true, ...(row.disabled ? { disabled: row.disabled } : {}) }])
  },
  /**
   * The server ended this account's sign-in: its tokens go, its row stays and says so, and says `disabled` when the server
   * answered that about the account (a new `keep` clears both).
   */
  async lost(accountId: string, disabled = false): Promise<void> {
    await phoneSignInSecrets.remove(accountId)
    const next = rows()
    if (next[accountId]?.email === undefined) return
    next[accountId] = { ...next[accountId], server: here(), signedOut: true, ...(disabled ? { disabled } : {}) }
    save(next)
  },
  async describe(accountId: string, space: PageSpace): Promise<void> {
    const next = rows()
    next[accountId] = { ...next[accountId], space, server: here() }
    save(next)
  },
  /** The sign-in of a kept account not shown was renewed (sessionCoordinator.enterThrough). */
  async renewed(accountId: string, tokens: { access_token: string; refresh_token: string }): Promise<void> {
    // One signed out or forgotten meanwhile stays so.
    if (await phoneSignInSecrets.get(accountId) === null) return
    await phoneSignInSecrets.write(accountId, JSON.stringify({ access_token: tokens.access_token, refresh_token: tokens.refresh_token }))
  },
  async open(accountId: string): Promise<{ access_token: string; refresh_token: string } | null> {
    const kept = await phoneSignInSecrets.get(accountId)
    return kept === null ? null : JSON.parse(kept) as { access_token: string; refresh_token: string }
  },
  /**
   * The account shown is being left for another, its sign-in staying: its push registration goes (the next account
   * registers this device) and the agent host lets go of it. ❌ The sign-out cleanup: it ends the login for good.
   */
  async leave(session: Session): Promise<true> {
    await keep(session)
    const release = Capacitor.getPlatform() === 'ios' ? iosPushReleaseEntry : androidPushReleaseEntry
    // A registration that could not be removed does not hold the switch: the next account's takes this device's token.
    await release.get()().catch((error: unknown) => log.error({ error: String(error) }, 'the account left could not release its push registration'))
    await releasePhoneHost(session.user.id, keep)
    return true
  },
}
phoneSignInsEntry.register(phonePageSignIns)
