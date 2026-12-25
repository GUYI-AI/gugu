import { useEffect, useSyncExternalStore } from 'react'
import { ACCOUNT_UNREAD_CHANNEL, type ListedPageSignIn, type PageSpace } from '../../../shared/account-process-mode'
import { platform } from '@/platform'
import { rendererLogger } from '@/lib/log'
import { sessionCoordinator } from '@/lib/sessionCoordinator'

/**
 * @@@spaces - the account switcher's rows (desktop account processes, design §4; the phone, @@@phone-sign-ins): every account
 * signed in on this device (the kept page sign-ins), what each page said it is (personal, or which organization), each one's unread badge as
 * its own process counts it (server/account-unread.ts), and the ones a switch found signed out. Personal first, then organizations
 * by name: ⌘⌥1…9 take them in this order.
 */
export type Space = {
  accountId: string
  kind: PageSpace['kind']
  /** The organization's name; null for a personal account (and for one whose page has not said yet: its email shows). */
  name: string | null
  email: string | null
  /** The masked number of an account that has no email. */
  phone: string | null
  unread: boolean
  /** A switch to it found it signed out here: it needs signing in again. */
  signedOut: boolean
}

type Bridge = { invoke(channel: string, ...args: unknown[]): Promise<unknown>; eventOn(channel: string, cb: (data: unknown) => void): () => void }
const log = rendererLogger('accounts/spaces')

let listed: readonly ListedPageSignIn[] = []
let unread: Readonly<Record<string, number>> = {}
const signedOut = new Set<string>()
let snapshot: readonly Space[] = []
let watching = false
const listeners = new Set<() => void>()

function bridge(): Bridge | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { electronAPI?: Bridge }).electronAPI ?? null
}

const ordered = (a: Space, b: Space) => (a.kind === b.kind ? 0 : a.kind === 'personal' ? -1 : 1)
  || (a.name ?? a.email ?? a.phone ?? a.accountId).localeCompare(b.name ?? b.email ?? b.phone ?? b.accountId)

function publish(): void {
  snapshot = listed.map(row => ({
    accountId: row.accountId, kind: row.space?.kind ?? 'personal', name: row.space?.kind === 'organization' ? row.space.name : null,
    email: row.email, phone: row.phone ?? null, unread: (unread[row.accountId] ?? 0) > 0, signedOut: signedOut.has(row.accountId),
  })).sort(ordered)
  for (const listener of [...listeners]) listener()
}

function watchUnread(): void {
  const electron = bridge()
  if (watching || !electron) return
  watching = true
  // The pushed map wins over the first read: a read answered before a push must not undo it.
  let pushed = false
  electron.eventOn(ACCOUNT_UNREAD_CHANNEL, (data) => { pushed = true; unread = data as Record<string, number>; publish() })
  void electron.invoke(ACCOUNT_UNREAD_CHANNEL).then((data) => { if (!pushed) { unread = data as Record<string, number>; publish() } })
}

export const spaces = {
  /** Whether this device keeps several accounts signed in (desktop account processes; the phone). */
  available: (): boolean => Boolean(platform.listPageSignIns && platform.openPageSignIn),
  /** Reads the accounts signed in here again (the menu opens, the shown account changed). */
  async refresh(): Promise<void> {
    if (!platform.listPageSignIns) return
    watchUnread()
    listed = await platform.listPageSignIns()
    publish()
  },
  subscribe(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener) },
  getSnapshot: (): readonly Space[] => snapshot,
  /**
   * Shows that account (sessionCoordinator.switchAccount): the one shown now stays signed in. 'needs-sign-in' when this
   * device can no longer sign it in; it is marked so until it is shown again.
   */
  async switchTo(accountId: string): Promise<'switched' | 'needs-sign-in'> {
    const result = await sessionCoordinator.switchAccount(accountId)
    if (result === 'needs-sign-in') signedOut.add(accountId)
    else signedOut.delete(accountId)
    await spaces.refresh()
    return result
  },
  /** The shown account's page says what it is, for its row while another is shown. */
  describe(accountId: string, space: PageSpace): void {
    signedOut.delete(accountId)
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
