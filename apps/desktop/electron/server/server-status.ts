/**
 * #6264 `gugu-server status` 的两种说法:给人看的几行字,和给桌面经 SSH 读的 JSON(`--json`,夹在标记之间,
 * 用户 rc 打的字混进来也不碍事,同 attach-protocol.ts 里的标记帧)。
 *
 * 说清「这个账号为什么不在这台机器上登着」:照 VS Code Tunnels(`code tunnel status` / 断开时提示
 * `code tunnel user login`)与 Tailscale 管理台(机器标「Expired」并说「重新认证」):离线 ≠ 登录没了,
 * 后者要告诉人去哪、敲什么。纯函数,单测钉住。
 */
import { cliText } from './cli-text'
import type { ServerAccount } from './server-layout'

const STATUS_JSON_BEGIN = '__GUGU_STATUS_BEGIN__'
const STATUS_JSON_END = '__GUGU_STATUS_END__'

type StatusAccount = {
  userId: string
  email: string | null
  signedIn: boolean
  running: boolean
  /** 实际活进程的包;读不到时为 null,不拿 pin 冒充。 */
  version?: string | null
  signedOut: ServerAccount['signedOut']
}

export type StatusReport = { home?: string; version: string | null; installedVersion?: string | null; supervisorVersion?: string | null; accounts: StatusAccount[]; migrationRequired?: boolean }

export function formatStatusJson(report: StatusReport): string {
  return `\n${STATUS_JSON_BEGIN}\n${JSON.stringify(report)}\n${STATUS_JSON_END}\n`
}

export function parseStatusJson(stdout: string): StatusReport | null {
  const begin = stdout.lastIndexOf(STATUS_JSON_BEGIN)
  if (begin < 0) return null
  const end = stdout.indexOf(STATUS_JSON_END, begin)
  if (end < 0) return null
  try {
    const value = JSON.parse(stdout.slice(begin + STATUS_JSON_BEGIN.length, end).trim()) as StatusReport
    return value && Array.isArray(value.accounts) && value.accounts.every(account => account
      && typeof account.userId === 'string' && typeof account.signedIn === 'boolean'
      && typeof account.running === 'boolean' && (account.email === null || typeof account.email === 'string')) ? value : null
  } catch {
    return null
  }
}

/** 给人看的「登录的账号」那几行。 */
export function formatAccountLines(accounts: readonly StatusAccount[], pidOf: (userId: string) => number | null): string[] {
  const text = cliText().status
  if (accounts.length === 0) return [text.noAccounts]
  const lines = [text.accounts]
  for (const account of accounts) {
    const who = account.email ?? account.userId
    if (account.signedIn) {
      const pid = pidOf(account.userId)
      lines.push(`  ${who}  ${pid ? text.running(pid) : text.notRunning}`)
    } else if (account.signedOut?.reason === 'removed') {
      lines.push(`  ${who}  ${text.removed(account.signedOut.at.slice(0, 16).replace('T', ' '))}`)
    } else if (account.signedOut?.reason === 'logout') {
      lines.push(`  ${who}  ${text.loggedOut}`)
    } else if (account.signedOut) {
      lines.push(`  ${who}  ${text.expired(account.signedOut.at.slice(0, 16).replace('T', ' '))}`)
    }
  }
  return lines
}
