/** Compatibility for released desktops. Selection belongs to the installation updater. */
import { currentDirectory } from './server-boot.cjs'
import fs from 'node:fs'
import path from 'node:path'
import { isServerVersion } from '@gugu/core/cloud/serverDesktopVersions'
import { VERSION_RESTART_RPC } from '@gugu/core/cloud/serverMachineHealth'
import type { DeviceRpcResponse } from '@gugu/core/cloud/deviceRpcProtocol'
import { MATCH_MARK, versionBinary } from './server-account-versions'
import { callAccountProcess, accountRequestError } from './account-call'
import { readServerAccount, type ServerAccount } from './server-layout'
import { readUpdateRecord } from './server-update-state'
import { cliText } from './cli-text'

const ID = /^[A-Za-z0-9:_-]{1,128}$/
type MatchArgs =
  | { mode: 'report'; account: string | null; desktop: string; version: string; protocol: number | null }
  | { mode: 'apply'; account: string | null; version: string; now: boolean }

export function parseMatchArgs(args: readonly string[]): MatchArgs | { error: string } {
  const values = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (!arg.startsWith('--')) return { error: cliText().unknownArgument(arg) }
    const [key, ...provided] = arg.slice(2).split(/=(.*)/s)
    values.set(key!, provided.at(0) ?? (key === 'now' ? '1' : (args[++i] ?? '')))
  }
  const account = values.get('account') ?? null
  if (account !== null && !ID.test(account)) return { error: cliText().accountNeedsId }
  const apply = values.get('apply')
  if (apply !== undefined) return isServerVersion(apply) ? { mode: 'apply', account, version: apply, now: values.has('now') } : { error: cliText().applyNeedsVersion }
  const desktop = values.get('desktop') ?? ''
  const version = values.get('version') ?? ''
  if (!ID.test(desktop) || !isServerVersion(version)) return { error: cliText().usageMatchVersion }
  const protocol = Number(values.get('protocol'))
  return { mode: 'report', account, desktop, version, protocol: Number.isInteger(protocol) && protocol > 0 ? protocol : null }
}

export type MatchDeps = {
  home: string
  account?: () => ServerAccount | null
  runningVersion: (account: ServerAccount) => string | null
  supervisorRunning: () => boolean
  call?: (account: ServerAccount, type: string, payload: unknown) => Promise<DeviceRpcResponse<unknown>>
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  waitMs?: number
}

async function callUpdate(account: ServerAccount, type: string, payload: unknown): Promise<DeviceRpcResponse<unknown>> {
  const answer = await callAccountProcess(account, { type, payload }, { timeoutMs: 15_000 })
  if ('code' in answer) return { error: { code: 'unavailable', message: answer.message } }
  return JSON.parse(answer.reply.toString('utf8')) as DeviceRpcResponse<unknown>
}

function matchVersions(home: string) {
  const versions = path.join(home, 'versions')
  let current: string | null = null
  try {
    const directory = currentDirectory(home)
    const version = path.basename(directory)
    if (path.dirname(directory) === fs.realpathSync(versions) && isServerVersion(version)) current = version
  } catch { /* An unresolved current is not an installed version. */ }
  const record = readUpdateRecord(home)
  return { current, ready: record?.state === 'ready' && fs.existsSync(versionBinary(versions, record.version)) ? record.version : null }
}

async function awaitRestartOutcome(ready: string, request: number, out: (line: string) => void, err: (line: string) => void, deps: MatchDeps): Promise<number> {
  const { now = Date.now, waitMs = 10 * 60_000,
    sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) } = deps
  for (const deadline = now() + waitMs; now() < deadline;) {
    const outcome = readUpdateRecord(deps.home)?.lastOutcome
    if (outcome?.request === request && outcome.kind !== 'waiting') {
      if (outcome.kind === 'switched' && outcome.target === ready) { out(`${MATCH_MARK} switched=${ready}`); return 0 }
      err(outcome.kind === 'rolledBack' ? cliText().matchVersion.rolledBack(outcome.bad, outcome.back)
        : cliText().matchVersion.unfinished(ready, outcome.kind))
      return 6
    }
    await sleep(500)
  }
  err(cliText().matchVersion.noOutcome(Math.round(waitMs / 1000)))
  return 4
}

export async function runMatchVersion(args: readonly string[], out: (line: string) => void, err: (line: string) => void, deps: MatchDeps): Promise<number> {
  const parsed = parseMatchArgs(args)
  if ('error' in parsed) { err(parsed.error); return 2 }
  const account = (deps.account ?? readServerAccount)()
  const accountError = accountRequestError(account, parsed.account)
  if (accountError || !account) { err(accountError ?? 'No current account'); return 5 }
  const { current, ready } = matchVersions(deps.home)
  if (parsed.mode === 'report') {
    const target = ready ?? current
    out(`${MATCH_MARK} target=${target ?? ''} running=${deps.runningVersion(account) ?? ''}`
      + ` installed=${Number(target !== null)} supervisor=${Number(deps.supervisorRunning())}`)
    return 0
  }
  if (!deps.supervisorRunning()) { err(cliText().matchVersion.notRunning); return 3 }
  if (!parsed.now || ready !== parsed.version) {
    err(cliText().matchVersion.notPrepared(parsed.version))
    return 8
  }
  const answer = await (deps.call ?? callUpdate)(account, VERSION_RESTART_RPC, { version: ready, confirmed: true })
  const receipt = answer.result as { requested?: unknown; at?: unknown } | undefined
  if (answer.error || receipt?.requested !== true || typeof receipt.at !== 'number' || !Number.isFinite(receipt.at)) {
    err(answer.error?.message ?? 'Server did not acknowledge this restart request')
    return 6
  }
  return await awaitRestartOutcome(ready, receipt.at, out, err, deps)
}
