import fs from 'node:fs'
import path from 'node:path'
import { ifPresent, removeStoredFile } from '../server/stored-path'
import { checkedAccountId, KeychainUnavailableError, type Seal } from './account-processes'

/** One signed-in account's page sign-in, as the window keeps it. */
export type PageSignIn = { accountId: string; email: string | null; accessToken: string; refreshToken: string }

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
    forget(accountId: string): void { removeStoredFile(fileOf(accountId)) },
    /** Every account signed in here, the one shown included. */
    list(): { accountId: string; email: string | null }[] {
      const names = ifPresent(() => fs.readdirSync(directory)) ?? []
      return names.filter(name => name.endsWith('.enc')).map(name => read(name.slice(0, -'.enc'.length))!)
        .map(({ accountId, email }) => ({ accountId, email }))
    },
  }
}

export type PageSignIns = ReturnType<typeof createPageSignIns>
