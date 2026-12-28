import fs from 'node:fs'
import path from 'node:path'
import { createLogger } from '../lib/logger'
import { ifPresent, removeStoredFile } from '../server/stored-path'
import { checkedAccountId } from './account-processes'
import type { ListedPageSignIn, PageSpace, ReachableSpace } from '../../shared/account-process-mode'
import { dataPath } from '@gugu/core/local/state/localData'

/** One signed-in account's page sign-in, as the window keeps it. */
export type PageSignIn = { accountId: string; email: string | null; accessToken: string; refreshToken: string }

function readReach(value: unknown): ReachableSpace[] {
  if (!Array.isArray(value)) throw new Error('The spaces an account can enter are a list')
  return value.slice(0, 100).map((entry: unknown) => {
    const { accountId, name, key } = (entry ?? {}) as Partial<Record<'accountId' | 'name' | 'key', unknown>>
    if (typeof accountId !== 'string' || typeof name !== 'string' || typeof key !== 'string') throw new Error('A space an account can enter is an account, a name and a key')
    return { accountId: accountId.slice(0, 64), name: name.slice(0, 200), key: key.slice(0, 200) }
  })
}

export function readPageSpace(value: unknown): PageSpace {
  const raw = value as { kind?: unknown; name?: unknown; reach?: unknown } | null
  if (!raw || (raw.kind !== 'personal' && raw.kind !== 'organization') || (raw.name !== null && typeof raw.name !== 'string')) throw new Error('A space is a kind (personal or organization) and a name')
  const { address } = raw as { address?: unknown }
  return { kind: raw.kind, name: raw.name === null ? null : raw.name.slice(0, 200), ...(raw.reach === undefined ? {} : { reach: readReach(raw.reach) }),
    ...(typeof address === 'string' ? { address: address.slice(0, 320) } : {}) }
}

/**
 * @@@page-sign-ins - accounts in their own processes (design §1): the page shows one account and holds one sign-in
 * (`sb-main`). The window keeps every signed-in account's page sign-in in `<userData>/page-sign-ins/<id>.sign-in` (0600, as
 * the sign-in the page itself keeps is plain): a switch hands the next one to the page (sessionCoordinator.switchAccount)
 * and signs no one out. Kept on every sign-in the page pushes (each renewal too); forgotten when that account signs out.
 * A sign-in the server ended drops its tokens and keeps the row, marked, so the account can be signed in again. ❌ Renewed here in the background: a refresh token does not expire with time, and the page
 * renews it once it shows that account again (design §2).
 * The switcher's rows come from plain files beside it (`<id>.json`: the email; `<id>.space.json`: what its page said it
 * is), so listing never reads a token, and a sign-in file that does not read fails that one switch alone: it is
 * forgotten and the person signs in again.
 */
export function createPageSignIns(userData: string) {
  const log = createLogger('account-process/page-sign-ins')
  const directory = dataPath(userData, 'page-sign-ins')
  const fileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.sign-in`)
  const rowFileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.json`)
  const spaceFileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.space.json`)
  const writeFile = (file: string, bytes: string | Buffer) => {
    const next = `${file}.next`
    fs.writeFileSync(next, bytes, { mode: 0o600 })
    fs.renameSync(next, file)
  }
  const space = (accountId: string): PageSpace | null => {
    const text = ifPresent(() => fs.readFileSync(spaceFileOf(accountId), 'utf8'))
    if (text === undefined) return null
    // Any kept kind but personal is an organization's, including what earlier versions wrote here.
    const kept = JSON.parse(text) as { kind?: unknown } | null
    return readPageSpace(kept && typeof kept.kind === 'string' && kept.kind !== 'personal' ? { ...kept, kind: 'organization' } : kept)
  }
  const email = (accountId: string): string | null => {
    const text = ifPresent(() => fs.readFileSync(rowFileOf(accountId), 'utf8'))
    const kept = text === undefined ? null : (JSON.parse(text) as { email?: unknown }).email
    return typeof kept === 'string' ? kept : null
  }
  const marked = (mark: 'signedOut' | 'disabled') => (accountId: string): true | null => {
    const text = ifPresent(() => fs.readFileSync(rowFileOf(accountId), 'utf8'))
    return text !== undefined && (JSON.parse(text) as Record<string, unknown>)[mark] === true ? true : null
  }
  const signedOut = marked('signedOut'), disabled = marked('disabled')
  const forget = (accountId: string): void => {
    removeStoredFile(fileOf(accountId)); removeStoredFile(rowFileOf(accountId)); removeStoredFile(spaceFileOf(accountId))
  }
  // One file that does not read (a torn write) leaves that part of its row unsaid, never the menu without its accounts.
  const told = <T>(accountId: string, what: string, read: (accountId: string) => T | null): T | null => {
    try {
      return read(accountId)
    } catch (error) {
      log.error({ accountId, what, error: String(error) }, 'A kept account\'s row does not read: listed without it')
      return null
    }
  }
  const row = (accountId: string): ListedPageSignIn | null => /^[A-Za-z0-9-]{1,64}$/.test(accountId)
    ? { accountId, email: told(accountId, 'email', email), space: told(accountId, 'space', space), signedOut: told(accountId, 'signed out', signedOut) === true,
      ...(told(accountId, 'disabled', disabled) ? { disabled: true as const } : {}) }
    : null
  return {
    keep(signIn: PageSignIn): void {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFile(fileOf(signIn.accountId), JSON.stringify({ accessToken: signIn.accessToken, refreshToken: signIn.refreshToken }))
      writeFile(rowFileOf(signIn.accountId), JSON.stringify({ email: signIn.email }))
    },
    /** The page renewed the sign-in of a kept account it does not show (sessionCoordinator.enterThrough). */
    renewed(accountId: string, tokens: { accessToken: string; refreshToken: string }): void {
      // One signed out or forgotten meanwhile stays so.
      if (!ifPresent(() => fs.statSync(fileOf(accountId)))) return
      writeFile(fileOf(accountId), JSON.stringify({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken }))
    },
    open(accountId: string): PageSignIn | null {
      const kept = ifPresent(() => fs.readFileSync(fileOf(accountId), 'utf8'))
      if (kept === undefined) return null
      let tokens: { accessToken: unknown; refreshToken: unknown }
      try {
        tokens = JSON.parse(kept) as typeof tokens
        if (typeof tokens.accessToken !== 'string' || typeof tokens.refreshToken !== 'string') throw new Error('it holds no sign-in')
      } catch (error) {
        // A torn write: this one sign-in is gone, its row stays (the switch asks its process for a fresh one).
        log.error({ accountId, error: String(error) }, 'A kept sign-in does not open: forgotten')
        removeStoredFile(fileOf(accountId))
        return null
      }
      return { accountId, email: told(accountId, 'email', email), accessToken: tokens.accessToken as string, refreshToken: tokens.refreshToken as string }
    },
    /** The page says what the account it shows is (personal, or which organization): kept beside its sign-in. */
    describe(accountId: string, described: PageSpace): void {
      if (!ifPresent(() => fs.statSync(rowFileOf(accountId)))) return
      writeFile(spaceFileOf(accountId), JSON.stringify(readPageSpace(described)))
    },
    forget,
    /**
     * The server ended this account's sign-in: its tokens go, its row stays and says so, and says `disabled` when the
     * server answered that about the account (a new `keep` clears both).
     */
    lost(accountId: string, asDisabled = false): void {
      removeStoredFile(fileOf(accountId))
      if (!ifPresent(() => fs.statSync(rowFileOf(accountId)))) return
      const mark = asDisabled || told(accountId, 'disabled', disabled) === true
      writeFile(rowFileOf(accountId), JSON.stringify({ email: told(accountId, 'email', email), signedOut: true, ...(mark ? { disabled: true } : {}) }))
    },
    /** Every account signed in here, the one shown included, with what its page last said it is. Reads no token. */
    list(): ListedPageSignIn[] {
      const names = ifPresent(() => fs.readdirSync(directory)) ?? []
      return names.filter(name => name.endsWith('.json') && !name.endsWith('.space.json'))
        .map(name => row(name.slice(0, -'.json'.length))).filter((listed): listed is ListedPageSignIn => listed !== null)
    },
  }
}

export type PageSignIns = ReturnType<typeof createPageSignIns>
