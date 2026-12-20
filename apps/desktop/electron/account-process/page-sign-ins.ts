import fs from 'node:fs'
import path from 'node:path'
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
 */
export function createPageSignIns(userData: string, seal: Seal) {
  const directory = path.join(userData, 'page-sign-ins')
  const fileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.enc`)
  const spaceFileOf = (accountId: string) => path.join(directory, `${checkedAccountId(accountId)}.space.json`)
  const space = (accountId: string): PageSpace | null => {
    const text = ifPresent(() => fs.readFileSync(spaceFileOf(accountId), 'utf8'))
    return text === undefined ? null : readPageSpace(JSON.parse(text))
  }
  const read = (accountId: string): PageSignIn | null => {
    const sealed = ifPresent(() => fs.readFileSync(fileOf(accountId)))
    if (!sealed) return null
    const { email, accessToken, refreshToken } = JSON.parse(seal.decrypt(sealed)) as Omit<PageSignIn, 'accountId'>
    return { accountId, email, accessToken, refreshToken }
  }
  return {
    keep(signIn: PageSignIn): void {
      if (!seal.available()) throw new KeychainUnavailableError('The system keychain is not available, so no sign-in can be kept')
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
      const file = fileOf(signIn.accountId), next = `${file}.next`
      const { accountId: _accountId, ...kept } = signIn
      fs.writeFileSync(next, seal.encrypt(JSON.stringify(kept)), { mode: 0o600 })
      fs.renameSync(next, file)
    },
    open: read,
    /** The page says what the account it shows is (personal, or which team): kept beside its sign-in, not sealed. */
    describe(accountId: string, described: PageSpace): void {
      if (!ifPresent(() => fs.statSync(fileOf(accountId)))) return
      const file = spaceFileOf(accountId), next = `${file}.next`
      fs.writeFileSync(next, JSON.stringify(readPageSpace(described)), { mode: 0o600 })
      fs.renameSync(next, file)
    },
    forget(accountId: string): void { removeStoredFile(fileOf(accountId)); removeStoredFile(spaceFileOf(accountId)) },
    /** Every account signed in here, the one shown included, with what its page last said it is. */
    list(): ListedPageSignIn[] {
      const names = ifPresent(() => fs.readdirSync(directory)) ?? []
      return names.filter(name => name.endsWith('.enc')).map(name => read(name.slice(0, -'.enc'.length))!)
        .map(({ accountId, email }) => ({ accountId, email, space: space(accountId) }))
    },
  }
}

export type PageSignIns = ReturnType<typeof createPageSignIns>
