import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { app } from 'electron'
import type Database from 'better-sqlite3'
import { listAgents } from '@gugu/core/local/state/agents'
import { agentOwnerUserId } from '@gugu/core/local/state/agentOwner'
import { removeAgentRuntimeSession } from '@gugu/core/local/agent/agentRuntimeSession'
import { clearHumanAuthSession, readHumanAuthSession } from '@gugu/core/local/identity/humanAuthSession'
import { privatePasswordVaultDirectory } from '@gugu/core/local/state/protectedPrivateStorage'
import { resolveGuguHome } from '@gugu/core/local/state/paths'
import { accountHomeEnv, createDesktopClosureService, type ClosureAccounts } from '../account-closure/service'
import { ClosureFailure } from '../account-closure/receipts'
import { removeClosureOwnerDirectory } from '../account-closure/owner-directory'
import { assertNoLiveAccountEngines } from '../account-closure/foreign-runtimes'
import { readDesktopClosureRetainedItems } from '../account-closure/retained-items'
import { eraseClosedAccountRoster } from '../account-closure/roster'
import { eraseClosedAccountPasswordData } from '../account-closure/password-data'
import { writeWhole } from '../account-process/account-home-carry'
import { ifPresent } from '../server/stored-path'
import { closePasswordVaultForAccountClosure } from '../password-vault/beta-host'
import { encryptedAppSecretsStore } from '../session/main/core/secrets/encrypted-app-secrets-store'
import { createImMessageStore } from '../session/main/core/im-messages/store'
import { flushLogWrites, setLogFileOwner } from '../session/main/lib/file-logger'
import { sqlite } from '../session/main/db/client'
import { resolveDefaultDatabasePath } from '../session/main/db/database-file'
import { openPhysicalDatabase } from '../session/main/db/physical-connection'
import { dataPath, homePath } from '@gugu/core/local/state/localData'

interface NativeHost {
  currentOwner(): Promise<string | null | undefined>
  stopOwner(ownerId: string): Promise<void>
  detachMainLog(ownerId: string): Promise<string[]>
  clearAuthMirror(ownerId: string): Promise<void>
  profileBinding: string
  /** Set where each account runs in its own process; null where the window runs the sessions itself. */
  accounts: ClosureAccounts | null
}
async function nonempty(path: string, excluding?: string): Promise<boolean> {
  try { return (await readdir(path)).some(name => name !== excluding) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}
const anyNonempty = async (paths: string[], excluding?: string) =>
  (await Promise.all(paths.map(path => nonempty(path, excluding)))).some(Boolean)

/** The window opens no account's database where accounts run in their own processes: its closure records are in a file of
 * its own, kept as its page sign-ins are (page-sign-ins.ts): 0600 and written whole, asking no system keychain (#6132). */
export function closureRecordsFile(file: string) {
  const read = () => JSON.parse(ifPresent(() => readFileSync(file, 'utf8')) ?? '{}') as Record<string, string>
  return {
    getSecret: async (key: string) => read()[key] ?? null,
    setSecret: async (key: string, value: string) => writeWhole(file, JSON.stringify({ ...read(), [key]: value })),
  }
}

/**
 * @@@closure-account-data - Where this computer keeps what an account had. A window that runs the sessions: the machine's
 * home and the database it has open. Accounts in their own processes: the account's folder (opened only here, once its
 * process has ended), and the machine's home too, which still has the originals of what was carried out of it
 * (account-home-carry.ts).
 */
function accountData(accounts: ClosureAccounts | null) {
  const userData = app.getPath('userData')
  return {
    secrets: accounts ? closureRecordsFile(dataPath(userData, 'account-closure.json')) : encryptedAppSecretsStore,
    homes: (ownerId: string) => accounts ? [accountHomeEnv(accounts.directory(ownerId)), process.env] : [process.env],
    dataFolders: (ownerId: string) => accounts ? [accounts.directory(ownerId), userData] : [userData],
    database<T>(ownerId: string, use: (connection: Database.Database) => T): T {
      if (!accounts) return use(sqlite)
      const connection = openPhysicalDatabase(resolveDefaultDatabasePath(accounts.directory(ownerId)))
      try { return use(connection) } finally { connection.close() }
    },
  }
}

/** Exported by the existing backend bundle. */
export function createDesktopAccountClosureHost(host: NativeHost) {
  const data = accountData(host.accounts)
  const service = createDesktopClosureService({
    profileBinding: host.profileBinding,
    secrets: data.secrets,
    currentOwner: host.currentOwner,
    stopOwner: host.stopOwner,
    restart: host.accounts?.restart,
    async recheckStopped(ownerId) {
      // The app may have been started again since preparation, and the account's process with it.
      await host.accounts?.stop(ownerId)
      for (const env of data.homes(ownerId)) await assertNoLiveAccountEngines(ownerId, env)
    },
    steps: [
      { name: 'account-message-cache', async run(scope) {
        data.database(scope.ownerId, connection => createImMessageStore(connection).clearAccount(scope.ownerId))
        return true
      } },
      { name: 'account-agent-credentials', async run(scope) {
        for (const env of data.homes(scope.ownerId)) {
          const agents = (await listAgents(env, { includeGuests: true })).filter(agent => agentOwnerUserId(agent) === scope.ownerId)
          // Keep the roster attribution until every token is removed. A failed
          // deletion can then repeat after a crash without losing its owner key.
          for (const agent of agents) if (agent.gugu_user_id) {
            if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(agent.gugu_user_id)) throw new ClosureFailure('closure_storage_unavailable')
            await removeAgentRuntimeSession(agent.gugu_user_id, env)
          }
        }
        return true
      } },
      { name: 'account-password-vault', async run(scope) {
        await closePasswordVaultForAccountClosure(scope.ownerId)
        await eraseClosedAccountPasswordData(privatePasswordVaultDirectory(), scope.ownerId)
        return true
      } },
      { name: 'account-diagnostic-logs', async run(scope) {
        const mainRoots = await host.detachMainLog(scope.ownerId)
        const target = setLogFileOwner(null)
        const roots = data.dataFolders(scope.ownerId).map(folder => dataPath(folder, 'logs'))
        // Explicit custom log destinations have no account attribution. Retain
        // those; only the fixed native account directory is erased here.
        if (roots.some(root => target?.startsWith(join(root, 'users', scope.ownerId) + '/'))) throw new ClosureFailure('closure_storage_unavailable')
        await flushLogWrites()
        for (const directory of new Set([...roots.map(root => join(root, 'users')), ...mainRoots])) await removeClosureOwnerDirectory(directory, scope.ownerId)
        return true
      } },
      { name: 'account-login-mirror', async run(scope) {
        for (const env of data.homes(scope.ownerId)) {
          const mirror = await readHumanAuthSession(env)
          if (mirror && mirror.user_id !== scope.ownerId) throw new ClosureFailure('wrong_local_owner')
          if (mirror) await clearHumanAuthSession(env)
        }
        await host.clearAuthMirror(scope.ownerId)
        return true
      } },
      { name: 'account-agent-roster', async run(scope) {
        for (const env of data.homes(scope.ownerId)) await eraseClosedAccountRoster(scope, env)
        return true
      } },
    ],
    retained: async ownerId => {
      const homes = data.homes(ownerId).map(env => resolveGuguHome(env))
      const files = {
        logs: await anyNonempty(data.dataFolders(ownerId).map(folder => dataPath(folder, 'logs')), 'users'),
        sharedCache: await anyNonempty(homes.flatMap(home => ['attachments', 'device-reads', 'project-files'].map(name => join(home, name)))),
        runtimeLedger: await anyNonempty(homes.map(home => homePath(home, 'engine-pids'))),
      }
      return data.database(ownerId, connection => readDesktopClosureRetainedItems(connection, files))
    },
  })
  return Object.assign(service, {
    /** Where this window keeps closure records: the V2 ones are kept there too. */
    secrets: data.secrets,
    /** Trusted-deleted receiver only: nothing writes this account's messages here again. */
    retireMessages: (ownerId: string) => data.database(ownerId, connection => createImMessageStore(connection).retireAccount(ownerId)),
  })
}
