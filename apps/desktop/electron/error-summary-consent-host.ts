import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { app, ipcMain, BrowserWindow } from 'electron'
import { createLogger } from './lib/logger'
import { createErrorSummaryConsentStore, decodeErrorSummaryConsent, ERROR_SUMMARY_CONSENT_CHANNELS as channels } from '../shared/error-summary-consent'
import { dataPath } from '@gugu/core/local/state/localData'
import { backend } from '@gugu/core/cloud/backend'

const consentFile = (data: string) => dataPath(data, 'error-summary-consent.json')
const scopeOf = (owner: string) => createHash('sha256').update(owner).digest('hex')
/** null = nothing saved yet; throws when the saved record cannot be read. */
function readRecord(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/**
 * In an account process: whether its account has summaries on, by the window's record (read, never written here).
 * Its data is `<window data>/accounts/<id>` (shared/session-layout.ts).
 */
export function accountErrorSummaryAllowed(): boolean {
  const account = process.env.GUGU_SERVER_ACCOUNT
  if (!account) return false
  const record = decodeErrorSummaryConsent(readRecord(consentFile(dirname(dirname(app.getPath('userData'))))))
  return record !== null && !record.denied[scopeOf(account)]
}

/** Whether the backend names anywhere to send to. With nowhere, "Help improve Gugu" is not offered. */
export const reportsSomewhere = (): boolean => Boolean(backend().errorReporting || backend().productEvents)

/** 「帮助改进咕咕」的本机记录:谁在用(哈希后的账号)→ 关没关。上报宿主每次发送前都来这里问一遍。 */
export function registerErrorSummaryConsent(deps: {
  eligible: boolean
  owner: () => string | null | undefined
}) {
  const file = consentFile(app.getPath('userData'))
  const discardPending = () => {
    try { unlinkSync(dataPath(app.getPath('userData'), 'pending-error-summaries.json')) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const changed = () => {
    ipcMain.emit(channels.changed)
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) window.webContents.send(channels.changed)
    }
  }
  const store = createErrorSummaryConsentStore({
    eligible: deps.eligible,
    scope: () => {
      const owner = deps.owner()
      return owner === undefined ? undefined : owner === null ? 'anonymous' : scopeOf(owner)
    },
    read: () => readRecord(file),
    save: record => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
    },
    changed,
    withdraw: discardPending,
  })
  // In-process callback only; IPC senders cannot serialize a function.
  ipcMain.on('error-summary:read-local-consent', (reply: unknown) => {
    if (typeof reply === 'function') reply(store.snapshot())
  })
  ipcMain.handle(channels.read, () => store.snapshot())
  ipcMain.handle(channels.write, (_event, decision: unknown, scope: unknown) => store.set(decision, scope))
  let previousOwner = deps.owner()
  return {
    ...store,
    identityChanged: () => {
      const owner = deps.owner()
      if (owner === previousOwner) return
      const previous = previousOwner
      previousOwner = owner
      // Saving can fail: the account is then blocked for this run, and the next start reads the record again.
      try { store.signedIn() } catch { createLogger('error-summary').warn('The choice made before signing in was not saved for this account') }
      changed()
      if (previous === undefined) return
      try { discardPending() } catch {
        store.block()
        createLogger('error-summary').warn('Pending summaries could not be cleared; reporting disabled for this session')
      }
    },
  }
}
