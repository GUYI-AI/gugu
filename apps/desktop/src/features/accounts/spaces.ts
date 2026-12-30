import { useEffect, useSyncExternalStore } from 'react'
import { edition } from '@gugu/edition/renderer'
import type { ListedPageSignIn, PageSpace } from '../../../shared/account-process-mode'
import { accountEmail } from '@gugu/core/shared/accountEmail'
import { platform } from '@/platform'
import { onAnotherServer } from '@/lib/account/pageSignInServer'
import { rendererLogger } from '@/lib/log'
import { sessionCoordinator } from '@/lib/sessionCoordinator'

/**
 * @@@spaces - the account switcher's rows (desktop account processes, design §4; the phone, @@@phone-sign-ins): every account
 * signed in on this device (the kept page sign-ins), what each page said it is (personal, or which organization),
 * and whether the server ended its sign-in. Personal first, then organizations by name: ⌘⌥1…9 take them in this order.
 */
export type Space = Pick<PageSpace, 'avatarUrl' | 'logo' | 'logoDark'> & {
  accountId: string
  kind: PageSpace['kind']
  /** The organization's name; null for a personal account (and for one whose page has not said yet). */
  name: string | null
  /** The address the person knows it by, the only one a row shows; null when there is none. */
  email: string | null
  /** PageSpace.address as its page said it: what signing this account in again is filled in with. */
  address?: string
  /** The self-hosted server it is on; absent = the official one. */
  server?: string
  /** The server ended its sign-in (kept with the row): it needs signing in again. */
  signedOut: boolean
  /** Signing it in again was answered that the account is disabled: the row says so and can only be removed. */
  disabled?: true
  /** This device has no sign-in for it that works, and another account kept here can enter it: which, and by what word. */
  through?: { accountId: string; key: string }
}

const log = rendererLogger('accounts/spaces')

let read = 0
let snapshot: readonly Space[] = []
const listeners = new Set<() => void>()

const ordered = (a: Space, b: Space) => (a.kind === b.kind ? 0 : a.kind === 'personal' ? -1 : 1)
  || (a.name ?? a.email ?? a.accountId).localeCompare(b.name ?? b.email ?? b.accountId)

function publish(listed: readonly ListedPageSignIn[]): void {
  const rows = new Map<string, Space>()
  // One row an account: should two servers know one by the same id, the server in use has it.
  for (const row of [...listed].sort((a, b) => Number(onAnotherServer(b)) - Number(onAnotherServer(a)))) rows.set(row.accountId, {
    accountId: row.accountId, kind: row.space?.kind ?? 'personal', name: row.space?.kind === 'organization' ? row.space.name : null,
    avatarUrl: row.space?.avatarUrl, logo: row.space?.logo, logoDark: row.space?.logoDark,
    email: row.space?.address ?? (accountEmail(row.email) || null), address: row.space?.address, signedOut: row.signedOut, disabled: row.disabled,
    ...(row.server ? { server: row.server } : {}),
  })
  // What the accounts kept here can enter, one row a space: a sign-in of its own kept here comes first.
  for (const via of edition.me.enterSpace ? listed : []) {
    if (via.signedOut || onAnotherServer(via)) continue
    for (const { accountId, name, key } of via.space?.reach ?? []) {
      const through = { accountId: via.accountId, key }
      const own = rows.get(accountId)
      if (!own) rows.set(accountId, { accountId, kind: 'organization', name, email: null, signedOut: false, through })
      else if (own.signedOut && !onAnotherServer(own)) rows.set(accountId, { ...own, signedOut: false, disabled: undefined, through })
    }
  }
  snapshot = [...rows.values()].sort(ordered)
  for (const listener of [...listeners]) listener()
}

export const spaces = {
  /** Whether this device keeps several accounts signed in (desktop account processes; the phone). */
  available: (): boolean => Boolean(platform.listPageSignIns && platform.openPageSignIn),
  /** Reads the accounts signed in here again (the menu opens, the shown account changed). */
  async refresh(): Promise<void> {
    if (!platform.listPageSignIns) return
    // A slow read started before a save or sign-out cannot bring the old row back.
    const turn = ++read
    const listed = await platform.listPageSignIns()
    if (turn === read) publish(listed)
  },
  subscribe(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener) },
  getSnapshot: (): readonly Space[] => snapshot,
  /**
   * Shows that account (sessionCoordinator.switchAccount, or enterThrough for one this device has no sign-in for): the
   * one shown now stays signed in. 'kept' when the person stays; 'needs-sign-in' when this device can no longer sign in
   * the account it would use (the row's own, or the one it is entered through), whose row then says so.
   */
  async switchTo(accountId: string, ...review: [reviewed?: number | null]): Promise<'switched' | 'kept' | 'needs-sign-in'> {
    const row = snapshot.find(space => space.accountId === accountId)
    if (row && onAnotherServer(row)) {
      await platform.moveToPageSignIn!(accountId, row.server ?? null, ...review)
      return 'kept'
    }
    const through = () => snapshot.find(space => space.accountId === accountId)?.through
    const enter = ({ accountId: via, key }: NonNullable<Space['through']>) =>
      sessionCoordinator.enterThrough(via, accessToken => edition.me.enterSpace!(key, accessToken), ...review)
    const before = through()
    let result = before ? await enter(before) : await sessionCoordinator.switchAccount(accountId, ...review)
    await spaces.refresh()
    // Its own sign-in turned out to be over on this very click, and another account kept here can enter it.
    const after = through()
    if (result === 'needs-sign-in' && !before && after) {
      result = await enter(after)
      await spaces.refresh()
    }
    return result
  },
  /** The shown account's page says what it is, for its row while another is shown. */
  describe(accountId: string, space: PageSpace): void {
    void platform.describePageSignIn?.(accountId, space).then(() => spaces.refresh(),
      (error: unknown) => log.error({ error: String(error) }, 'the shown account could not be described for the switcher'))
  },
}

/** The switcher's rows, read again whenever `key` changes (the menu opens, the shown account changes). */
export function useSpaces(key: string | null): readonly Space[] {
  const rows = useSyncExternalStore(spaces.subscribe, spaces.getSnapshot)
  useEffect(() => {
    if (key === null) return
    spaces.refresh().catch((error: unknown) => log.error({ error: String(error) }, 'the accounts signed in here could not be read'))
  }, [key])
  return rows
}
