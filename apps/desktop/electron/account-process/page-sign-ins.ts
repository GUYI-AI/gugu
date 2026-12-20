import fs from 'node:fs'
import path from 'node:path'
import { createLogger } from '../lib/logger'
import { ifPresent, removeStoredFile } from '../server/stored-path'
import { checkedAccountId, KeychainUnavailableError, type Seal } from './account-processes'
import type { ListedPageSignIn, PageSpace } from '../../shared/account-process-mode'

/** One signed-in account's page sign-in, as the window keeps it. */
export type PageSignIn = { accountId: string; email: string | null; accessToken: string; refreshToken: string }

export function readPageSpace(value: unknown): PageSpace {
  const raw = value as { kind?: unknown; name?: unknown } | null
  if (!raw || (raw.kind !== 'personal' && raw.kind !== 'team') || (raw.name !== null && typeof raw.name !== 'string')) throw new Error('A space is a kind (personal or team) and a name')
  return { kind: raw.kind, name: raw.name === null ? null : raw.name.slice(0, 200) }
}

/**
 * @@@page-sign-ins - accounts in their own processes (design §1): the page shows one account and holds one sign-in
 * (`sb-main`). The window keeps every signed-in account's page sign-in, sealed by the system keychain as the account keys
 * are, in `<userData>/page-sign-ins/<id>.enc`: a switch hands the next one to the page (sessionCoordinator.switchAccount)
 * and signs no one out. Kept on every sign-in the page pushes (each renewal too); forgotten when that account signs out
 * or its sign-in is lost. ❌ Renewed here in the background: a refresh token does not expire with time, and the page
 * renews it once it shows that account again (design §2).
 * The switcher's rows come from plain files beside it (`<id>.json`: the email; `<id>.space.json`: what its page said it
 * is), so listing never unseals a token, and a sealed file that does not open fails that one switch alone: it is
 * forgotten and the account's process grants the page a fresh sign-in (or the person signs in again).
 */
export function createPageSignIns(userData: string, seal: Seal) {
  const log = createLogger('account-process/page-sign-ins')
  const directory = path.join(userData, 'page-sign-ins')
  const fileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.enc`)
  const rowFileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.json`)
  const spaceFileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.space.json`)
  const writeFile = (file: string, bytes: string | Buffer) => {
    const next = `${file}.next`
    fs.writeFileSync(next, bytes, { mode: 0o600 })
    fs.renameSync(next, file)
  }
  const space = (accountId: string): PageSpace | null => {
    const text = ifPresent(() => fs.readFileSync(spaceFileOf(accountId), 'utf8'))
    return text === undefined ? null : readPageSpace(JSON.parse(text))
  }
  const email = (accountId: string): string | null => {
    const text = ifPresent(() => fs.readFileSync(rowFileOf(accountId), 'utf8'))
    const kept = text === undefined ? null : (JSON.parse(text) as { email?: unknown }).email
    return typeof kept === 'string' ? kept : null
  }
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
    ? { accountId, email: told(accountId, 'email', email), space: told(accountId, 'space', space) }
    : null
  return {
    /** Whether a sign-in can be kept here: not without the system keychain (Linux with no keyring), where the switcher lists nothing. */
    keeps: (): boolean => seal.available(),
    keep(signIn: PageSignIn): void {
      if (!seal.available()) throw new KeychainUnavailableError('The system keychain is not available, so no sign-in can be kept')
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFile(fileOf(signIn.accountId), seal.encrypt(JSON.stringify({ accessToken: signIn.accessToken, refreshToken: signIn.refreshToken })))
      writeFile(rowFileOf(signIn.accountId), JSON.stringify({ email: signIn.email }))
    },
    open(accountId: string): PageSignIn | null {
      const sealed = ifPresent(() => fs.readFileSync(fileOf(accountId)))
      if (!sealed) return null
      let tokens: { accessToken: unknown; refreshToken: unknown }
      try {
        tokens = JSON.parse(seal.decrypt(sealed)) as typeof tokens
        if (typeof tokens.accessToken !== 'string' || typeof tokens.refreshToken !== 'string') throw new Error('it holds no sign-in')
      } catch (error) {
        // A keychain reset, a torn write: this one sign-in is gone, its row stays (the switch asks its process for a fresh one).
        log.error({ accountId, error: String(error) }, 'A kept sign-in does not open: forgotten')
        removeStoredFile(fileOf(accountId))
        return null
      }
      return { accountId, email: told(accountId, 'email', email), accessToken: tokens.accessToken as string, refreshToken: tokens.refreshToken as string }
    },
    /** The page says what the account it shows is (personal, or which team): kept beside its sign-in, not sealed. */
    describe(accountId: string, described: PageSpace): void {
      if (!ifPresent(() => fs.statSync(rowFileOf(accountId)))) return
      writeFile(spaceFileOf(accountId), JSON.stringify(readPageSpace(described)))
    },
    forget,
    /** Every account signed in here, the one shown included, with what its page last said it is. Unseals nothing. */
    list(): ListedPageSignIn[] {
      const names = ifPresent(() => fs.readdirSync(directory)) ?? []
      return names.filter(name => name.endsWith('.json') && !name.endsWith('.space.json'))
        .map(name => row(name.slice(0, -'.json'.length))).filter((listed): listed is ListedPageSignIn => listed !== null)
    },
  }
}

export type PageSignIns = ReturnType<typeof createPageSignIns>
