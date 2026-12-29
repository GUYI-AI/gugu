import { Capacitor } from '@capacitor/core'
import { builtInSupabaseUrl } from '@gugu/core/cloud/config'
import { ownServer } from '@gugu/core/cloud/ownServer'
import type { Session } from '@supabase/supabase-js'
import { readPageSpace } from '../../../shared/page-space'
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
/** The account the app is moved to another server to show, held over the page's reload. */
const ARRIVING = 'gugu.phoneSignIns.arriving'
/**
 * `email` is there once a sign-in is kept; a space can be said before that. `server`: the self-hosted server the account
 * is on, null the official one; absent only on a row saved before rows said it. `shownAt`: when it was last the one shown.
 */
type Row = { email?: string | null; space?: PageSpace; signedOut?: true; disabled?: true; server?: string | null; shownAt?: number }
const log = rendererLogger('accounts/phone-sign-ins')

const rows = (): Record<string, Row> => JSON.parse(localStorage.getItem(INDEX) ?? '{}') as Record<string, Row>
const save = (next: Record<string, Row>): void => localStorage.setItem(INDEX, JSON.stringify(next))
const here = (): string | null => ownServer()?.url ?? null

/**
 * @@@row-server - A kept sign-in is used with its own server only, so every row says which one that is. A row
 * saved before rows named their server is placed by who issued its sign-in. Official is only what is known to be: the
 * address this build was made with, or the internal one the official server names. Anything else is that server's own.
 */
const OFFICIAL_INTERNAL_ISSUER = 'http://127.0.0.1:54321/auth/v1'
function issuingServer(accessToken: string): string | null {
  const { iss } = JSON.parse(atob(accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { iss: string }
  const issuer = new URL(iss), official = builtInSupabaseUrl()
  return iss === OFFICIAL_INTERNAL_ISSUER || (official && issuer.origin === new URL(official).origin) ? null : issuer.origin
}

async function readKept(accountId: string): Promise<{ access_token: string; refresh_token: string } | null> {
  const kept = await phoneSignInSecrets.get(accountId)
  return kept === null ? null : JSON.parse(kept) as { access_token: string; refresh_token: string }
}

async function placedRows(): Promise<Record<string, Row>> {
  for (const [accountId, row] of Object.entries(rows())) {
    // A row not shown since rows began to say when (shownAt) is placed again: what it says may predate this rule.
    if (row.server !== undefined && (row.server !== null || row.shownAt !== undefined)) continue
    const kept = await readKept(accountId)
    const server = kept ? issuingServer(kept.access_token) : row.server ?? null
    // Read again: the list may have changed while the sign-in was read.
    const next = rows()
    if (next[accountId] && next[accountId].server === row.server && server !== row.server) save({ ...next, [accountId]: { ...next[accountId], server } })
  }
  return rows()
}

async function keep(session: Session): Promise<void> {
  const id = session.user.id
  await phoneSignInSecrets.write(id, JSON.stringify({ access_token: session.access_token, refresh_token: session.refresh_token }))
  const next = rows()
  next[id] = { space: next[id]?.server === here() ? next[id].space : undefined, email: accountEmail(session.user.email) || null, server: here(), shownAt: Date.now() }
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
    return Object.entries(await placedRows()).flatMap(([accountId, row]) => row.email === undefined ? [] : [{ accountId, email: row.email, space: row.space ?? null, signedOut: row.signedOut === true, ...(row.disabled ? { disabled: row.disabled } : {}), ...(row.server ? { server: row.server } : {}) }])
  },
  /** The account of that server shown here last that still signs in: what a move there shows. */
  async lastShownOn(server: string | null): Promise<string | null> {
    const there = Object.entries(await placedRows()).filter(([, row]) => row.server === server && row.email !== undefined && !row.signedOut)
    return there.sort(([, a], [, b]) => (b.shownAt ?? 0) - (a.shownAt ?? 0))[0]?.[0] ?? null
  },
  /** The account the page about to load is to show; null for whichever it would show by itself. */
  arriveAt(accountId: string | null): void {
    if (accountId) localStorage.setItem(ARRIVING, accountId)
    else localStorage.removeItem(ARRIVING)
  },
  /** Answered once, and only on that account's own server: a move cut short leaves the app on the old one. */
  arriving(): string | null {
    const accountId = localStorage.getItem(ARRIVING)
    localStorage.removeItem(ARRIVING)
    return accountId !== null && rows()[accountId]?.server === here() ? accountId : null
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
    const row = next[accountId]
    next[accountId] = { ...(row?.server === here() ? row : {}), space: readPageSpace(space), server: here() }
    save(next)
  },
  /** The sign-in of a kept account not shown was renewed (sessionCoordinator.enterThrough). */
  async renewed(accountId: string, tokens: { access_token: string; refresh_token: string }): Promise<void> {
    // One signed out or forgotten meanwhile stays so.
    if (await phoneSignInSecrets.get(accountId) === null) return
    await phoneSignInSecrets.write(accountId, JSON.stringify({ access_token: tokens.access_token, refresh_token: tokens.refresh_token }))
  },
  /** Hands a sign-in out for use, so only on its own server. Rejects elsewhere: null would read as signed out. */
  async open(accountId: string): Promise<{ access_token: string; refresh_token: string } | null> {
    const server = (await placedRows())[accountId]?.server
    if (server !== undefined && server !== here()) throw new Error('This sign-in belongs to another server')
    return readKept(accountId)
  },
  /**
   * The account shown is being left for another, its sign-in staying: its push registration goes (the next account
   * registers this device) and the agent host lets go of it. ❌ The sign-out cleanup: it ends the login for good.
   */
  async leave(session: Session): Promise<true> {
    await keep(session)
    const release = Capacitor.getPlatform() === 'ios' ? iosPushReleaseEntry : androidPushReleaseEntry
    // A registration that could not be removed does not hold the switch. On the same server the next account's takes this
    // device's token; a server left for another may keep pushing.
    await release.get()().catch((error: unknown) => log.error({ error: String(error) }, 'the account left could not release its push registration'))
    await releasePhoneHost(session.user.id, keep)
    return true
  },
}
phoneSignInsEntry.register(phonePageSignIns)
