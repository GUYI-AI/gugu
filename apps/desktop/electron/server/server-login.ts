/**
 * `gugu-server login`:服务器上没有浏览器时的登录(product spec 第 2 条)。
 *
 * 终端打出一个链接和一串短码;人在手机或电脑上打开、用邮箱验证码登录、看清是哪台机器后点「允许」;
 * 这里轮询到批准,拿一次性的 magiclink token_hash 向 GoTrue 换**这台 server 自己的**会话链,
 * 加密存进数据目录。正在跑的 server 发现会话文件出现就自己接上(见 server-auth.ts 的 watch)。
 *
 * 轮询遵守 RFC 8628:按服务端给的间隔;收到 slow_down 就把间隔加 5 秒;access_denied / expired_token 停。
 *
 * `gugu-server login --grant-stdin`:桌面经 SSH 一步装好时用(product spec「从桌面用 SSH 一步装好」)。
 * 桌面以自己登着的身份向 server-login/grant 要一条**已批准**的请求,把取件凭证(device_code)从 SSH 的
 * 标准输入递进来 —— ❌ 不走命令行参数(ps 看得见)、❌ 不走环境变量;这里跳过「打链接 + 短码」,直接进同一个 poll。
 * 结果另打一行机器可读的标记(见 LOGIN_RESULT_MARK),桌面据此显示「登上了谁、这台机器上还登着谁」。
 *
 * #6264 机器上限:start 与 poll 都带上这台的 machine_id(与设备行同一个),云端据此判「是不是新机器、超没超上限」。
 * 超了 poll 回 machine_limit(limit / used / max):这里说成人话;桌面那条另打 `LOGIN_ERROR_MARK machine_limit {json}`。
 */
import { causeCode, egress, EgressError } from '@gugu/core/shared/egress'
import { REMOTE_TUNNEL_OPEN } from '@gugu/core/cloud/remoteTunnel'
import { serverCommand } from '@gugu/core/cloud/serverCommand'
import os from 'node:os'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import {
  MACHINE_LIMIT_ERROR,
  parseMachineLimitRefusal,
  resolveLocalDeviceId,
  resolveServerMachineId,
  userIdFromSupabaseAccessToken,
  type DeviceHeartbeatTableClient,
} from '@gugu/core'
import { adoptDeviceName, renameDevice, type DeviceLabelClient, type DeviceRpcClient } from '@gugu/core/cloud/devices'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { writeStoredServerSession, type ServerSessionTokens } from './server-auth'
import { cloudMintGrant } from './ssh-install/system'
import type { RuntimeAuth } from '@gugu/core'
import { storedPathPresent } from './stored-path'
import { changeSignInUnderLock, ServerSignInBusyError, withServerSignInLock } from './desktop-account-control'
import { AccountInstanceLock } from './server-account-instance-lock'
import { prepareAccountLogin, assertAccountLayoutReady, assertAccountLogin } from './server-startup'
import { UNINSTALL_ARCHIVE_PENDING, UNINSTALL_ARCHIVE_RECEIPT } from './server-names'
import { LOGIN_ERROR_MARK, LOGIN_RESULT_MARK } from './server-login-marks'
import { EXIT_CONFIG } from './server-exit'
import { cliText } from './cli-text'
import { controllerOwnsUpdates } from './server-package-environment.mts'
import { accountDataDir, applyAccountEnv, clearSignedOutMark, emailFromAccessToken, readServerAccount, serverHome, SESSION_FILE, writeAccountMeta, writeServerConnectVia } from './server-layout'

type StartResponse = { device_code: string; user_code: string; expires_in: number; interval: number }

function functionsUrl(path: string): string {
  return `${getSupabaseUrl().replace(/\/$/, '')}/functions/v1/server-login${path}`
}

/** 这台 server 的机器标识;读不到(安装目录不可写之类)就不报 —— 云端照旧放行,由设备行那一道兜住。 */
async function machineIdOrNull(): Promise<string | null> {
  try {
    return await resolveServerMachineId(process.env)
  } catch {
    return null
  }
}

function machineInfo(machineId: string | null): Record<string, string> {
  let user = ''
  try {
    user = os.userInfo().username
  } catch {
    user = process.env.USER ?? ''
  }
  return {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    user,
    version: app.getVersion(),
    ...(machineId ? { machine_id: machineId } : {}),
  }
}

async function postJson(url: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const response = await egress.fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: getSupabaseAnonKey() },
    body: JSON.stringify(body),
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  return { status: response.status, data }
}

/** 用一次性 token_hash 向 GoTrue 换一条全新的会话(access + refresh)。 */
async function exchangeTokenHash(tokenHash: string, type: string): Promise<{ accessToken: string; refreshToken: string }> {
  const response = await egress.fetch(`${getSupabaseUrl().replace(/\/$/, '')}/auth/v1/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: getSupabaseAnonKey() },
    body: JSON.stringify({ type, token_hash: tokenHash }),
  })
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; msg?: string }
  if (!response.ok || !data.access_token || !data.refresh_token) {
    throw new Error(cliText().login.sessionFailed(response.status, data.msg ?? JSON.stringify(data)))
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token }
}

/**
 * 这个账号的进程上线后在「在哪跑」里会是哪台设备(#6264:桌面据此记下「这台是用 SSH 装上的」,
 * 它的「编程」会话才能直连出终端)。
 *
 * 用的是账号进程**同一个**解析函数、同一套输入:数据目录已经指到这个账号(applyAccountEnv 之后),
 * tier 与 main.ts 同一个来源(server 入口已设 GUGU_TIER);云端已有这台机器这个人的设备行就沿用它。
 * 读不到就抛错，由调用方决定这次操作是否依赖设备行。
 */
export async function deviceIdForAccount(userId: string, accessToken: string): Promise<string> {
  const heartbeatClient = createGuguSupabaseClient({
    schema: 'identity',
    headers: { Authorization: `Bearer ${accessToken}` },
  }) as unknown as DeviceHeartbeatTableClient
  // A deployed server's own sign-in and unregistration: this is a server device.
  return await resolveLocalDeviceId({ userId, deviceKind: 'server', heartbeatClient, env: process.env })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Out = (line: string) => void
const defaultOut: Out = (l) => process.stdout.write(`${l}\n`)

/** 从标准输入读第一行(桌面递进来的 device_code)。读到 EOF 还没有换行也算。 */
async function readFirstStdinLine(): Promise<string> {
  let buffered = ''
  for await (const chunk of process.stdin) {
    buffered += String(chunk)
    const newline = buffered.indexOf('\n')
    if (newline >= 0) return buffered.slice(0, newline).trim()
    if (buffered.length > 4096) break
  }
  return buffered.trim()
}

/**
 * The desktop window's account process (`desktop-account`): the window asked server-login/grant for an approved request
 * as the signed-in person; this process redeems it for a session chain of its own (never the window's refresh token,
 * which rotates). The account it names must be the one the window started this process for. The signed-out mark it clears
 * is in its own directory (`dataDir`, the window's accounts/<id>): each process clears only its own, and a deployed server's
 * account data is never touched from here.
 */
export async function redeemDesktopGrant(deviceCode: string, accountId: string, dataDir: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(deviceCode)) throw new Error('The desktop handed no valid sign-in grant')
  const polled = await postJson(functionsUrl('/poll'), { device_code: deviceCode })
  if (polled.status !== 200 || typeof polled.data.token_hash !== 'string') {
    throw new Error(`The sign-in grant was refused: ${String(polled.data.error ?? `http_${polled.status}`)}`)
  }
  const tokens = await exchangeTokenHash(polled.data.token_hash, String(polled.data.type ?? 'magiclink'))
  const userId = userIdFromSupabaseAccessToken(tokens.accessToken)
  if (userId !== accountId) throw new Error('The sign-in grant is for another account')
  writeStoredServerSession(tokens)
  clearSignedOutMark(dataDir)
}

/**
 * A fresh sign-in for the window's page of this account (accounts in their own processes, design §2), when the one the
 * window kept no longer renews: approved by this process's own sign-in (server-login/grant, as the window grants a
 * process) and redeemed for a session chain of the page's own — never this process's, which renews on its own.
 */
export async function mintPageSignIn(getAuth: () => Promise<RuntimeAuth | null>, accountId: string): Promise<ServerSessionTokens> {
  const minted = await cloudMintGrant(getAuth)({ hostname: os.hostname(), platform: process.platform, arch: process.arch, user: os.userInfo().username })
  if ('error' in minted) throw new Error(`No sign-in grant for the page: ${minted.error}${minted.detail ? ` (${minted.detail})` : ''}`)
  const polled = await postJson(functionsUrl('/poll'), { device_code: minted.deviceCode })
  if (polled.status !== 200 || typeof polled.data.token_hash !== 'string') {
    throw new Error(`The page's sign-in grant was refused: ${String(polled.data.error ?? `http_${polled.status}`)}`)
  }
  const tokens = await exchangeTokenHash(polled.data.token_hash, String(polled.data.type ?? 'magiclink'))
  if (userIdFromSupabaseAccessToken(tokens.accessToken) !== accountId) throw new Error('The page\'s sign-in grant is for another account')
  return tokens
}

/**
 * The login's sign-in published in the account's `dataDir` (where the session file is written, applyAccountEnv): holding
 * the account's lock, and only while no sign-in is stored there (re-signed-in, the signed-out mark goes with it). A
 * logout or uninstall decides and removes under the same lock, so this login never appears between its check and its
 * removal. False: signed in there meanwhile, nothing written.
 */
export function publishLogin(dataDir: string, tokens: ServerSessionTokens, lock = new AccountInstanceLock()): boolean {
  return changeSignInUnderLock(dataDir, lock, () => !storedPathPresent(join(dataDir, SESSION_FILE)), () => {
    writeStoredServerSession(tokens)
    clearSignedOutMark(dataDir)
  })
}

/** 远程隧道暂不开放、交互登录被关掉(install.sh 据此不再补一句「登录没完成」)。 */
const LOGIN_EXIT_TUNNEL_CLOSED = 3

export async function runServerLogin(out: Out = defaultOut, args: readonly string[] = []): Promise<number> {
  try {
    return await signIn(out, args)
  } catch (error) {
    if (!(error instanceof EgressError)) throw error
    // A desktop app adding this machine over SSH tells "no network" by the code (ssh-install/logic.ts isCloudUnreachable).
    out(cliText().login.noNetwork(`${error.host} (${causeCode(error) ?? 'fetch failed'})`))
    return 1
  }
}

async function signIn(out: Out, args: readonly string[]): Promise<number> {
  const text = cliText().login
  try { assertAccountLayoutReady(serverHome()) }
  catch (error) {
    const accounts = (error as { needsMigration?: string }).needsMigration
    out(accounts ? cliText().status.needsMigration(accounts) : error instanceof Error ? error.message : String(error))
    return EXIT_CONFIG
  }
  const existing = readServerAccount()
  if (existing?.signedIn) {
    out(text.alreadySignedIn(existing.email ?? existing.userId))
    return 1
  }
  const nameAt = args.indexOf('--name')
  const name = nameAt >= 0 ? args[nameAt + 1]?.trim() || null : null
  if (nameAt >= 0 && (!name || name.startsWith('--'))) {
    out(text.nameMissing)
    return 2
  }
  if (args.includes('--grant-stdin')) {
    const deviceCode = await readFirstStdinLine()
    // device_code 是 base64url;形状不对就当场说,❌ 拿去 poll 换一个含糊的 invalid_request。
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(deviceCode)) {
      out(`${LOGIN_ERROR_MARK}invalid_grant`)
      out(text.noGrant)
      return 1
    }
    return pollUntilDone(out, deviceCode, 1000, Date.now() + 5 * 60 * 1000, true, await machineIdOrNull(), name)
  }
  // 链接 + 短码是远程隧道的入口;暂不开放时说清该怎么加这台机器,❌ 发一条谁也用不上的登录请求。
  if (!REMOTE_TUNNEL_OPEN) {
    out(text.tunnelClosed)
    return LOGIN_EXIT_TUNNEL_CLOSED
  }
  const machineId = await machineIdOrNull()
  const started = await postJson(functionsUrl('/start'), { machine: machineInfo(machineId) })
  if (started.status !== 200) {
    out(text.notStarted(started.status, JSON.stringify(started.data)))
    return 1
  }
  const start = started.data as unknown as StartResponse
  const link = `${functionsUrl('')}?code=${encodeURIComponent(start.user_code)}`
  out('')
  out(text.openLink)
  out('')
  out(`  ${link}`)
  out('')
  out(text.code(start.user_code, Math.round(start.expires_in / 60)))
  out('')
  out(text.check(os.hostname()))
  out(text.notYou)
  out('')
  out(text.waiting)

  return pollUntilDone(out, start.device_code, Math.max(1, start.interval) * 1000, Date.now() + start.expires_in * 1000, false, machineId, name)
}

async function pollUntilDone(
  out: Out,
  deviceCode: string,
  initialIntervalMs: number,
  deadline: number,
  fromGrant: boolean,
  machineId: string | null,
  name: string | null = null,
): Promise<number> {
  const text = cliText().login
  let interval = initialIntervalMs
  // 桌面递来的是已批准的请求:第一轮不必先等。
  let first = fromGrant
  while (Date.now() < deadline) {
    if (!first) await sleep(interval)
    first = false
    const polled = await postJson(functionsUrl('/poll'), { device_code: deviceCode, ...(machineId ? { machine_id: machineId } : {}) })
    if (polled.status === 200 && typeof polled.data.token_hash === 'string') {
      return finishApprovedLogin(out, polled.data.token_hash, String(polled.data.type ?? 'magiclink'), fromGrant, name)
    }
    const error = String(polled.data.error ?? '')
    if (error === 'authorization_pending') continue
    if (error === MACHINE_LIMIT_ERROR) {
      const refusal = parseMachineLimitRefusal(polled.data)
      if (fromGrant) out(`${LOGIN_ERROR_MARK}${MACHINE_LIMIT_ERROR} ${JSON.stringify(refusal ?? {})}`)
      out(text.machineLimit(refusal))
      return 1
    }
    if (fromGrant && error !== 'slow_down') out(`${LOGIN_ERROR_MARK}${error || `http_${polled.status}`}`)
    if (error === 'slow_down') {
      interval += 5000
      continue
    }
    if (error === 'access_denied') {
      out(text.denied)
      return 1
    }
    if (error === 'expired_token') {
      out(text.expired)
      return 1
    }
    out(text.failed(polled.status, JSON.stringify(polled.data)))
    return 1
  }
  if (fromGrant) out(`${LOGIN_ERROR_MARK}expired_token`)
  out(text.expired)
  return 1
}

/**
 * The login's part under the server's sign-in lock (@@@server-sign-in-lock): whose the account's directory is, choosing
 * it (retiring another account's), its name, and the sign-in published. No other login can move the directory between
 * this check and the write. A number: refused, that exit code; null: published.
 */
async function signInHere(
  out: Out, tokens: ServerSessionTokens, userId: string, email: string | null, fromGrant: boolean, name: string | null,
): Promise<number | null> {
  const text = cliText().login
  try { assertAccountLogin(readServerAccount(), userId) }
  catch (error) { out(error instanceof Error ? error.message : String(error)); return EXIT_CONFIG }
  // 知道是谁之后才把数据目录指到这个账号自己的目录,再落登录态(替身的 userData 第一次读到就缓存住)。
  prepareAccountLogin(serverHome(), userId)
  applyAccountEnv(userId)
  rmSync(join(serverHome(), UNINSTALL_ARCHIVE_RECEIPT), { force: true })
  rmSync(join(serverHome(), UNINSTALL_ARCHIVE_PENDING), { force: true })
  writeAccountMeta(userId, email)
  // Save the name before publishing the session: a waiting server can start its heartbeat as soon as the session appears.
  writeServerConnectVia(accountDataDir(), fromGrant ? 'ssh' : 'tunnel', { name })
  if (!fromGrant && name) {
    let deviceId: string
    try {
      deviceId = await deviceIdForAccount(userId, tokens.accessToken)
    } catch (error) {
      out(text.deviceNotRegistered(error instanceof Error ? error.message : String(error)))
      return 1
    }
    try {
      // Use the owner-scoped rename RPC so heartbeats keep the explicit name.
      const client = createGuguSupabaseClient({ schema: 'identity', headers: { Authorization: `Bearer ${tokens.accessToken}` } })
      await renameDevice(client as unknown as DeviceRpcClient, deviceId, name)
    } catch (error) {
      out(text.nameNotSet(JSON.stringify(name), error instanceof Error ? error.message : String(error)))
      return 1
    }
  }
  if (!publishLogin(accountDataDir(), tokens)) {
    out(text.signedInMeanwhile)
    return 1
  }
  return null
}

/** The login's sign-in, chosen, checked and published under the server's sign-in lock (signInHere); null: published. */
export async function signInServerAccount(
  out: Out, tokens: ServerSessionTokens, userId: string, email: string | null, fromGrant: boolean, name: string | null,
): Promise<number | null> {
  try { return await withServerSignInLock(serverHome(), new AccountInstanceLock(), () => signInHere(out, tokens, userId, email, fromGrant, name)) }
  catch (error) {
    if (!(error instanceof ServerSignInBusyError)) throw error
    out(error.message)
    return 1
  }
}

async function finishApprovedLogin(
  out: Out, tokenHash: string, tokenType: string, fromGrant: boolean, name: string | null,
): Promise<number> {
  const tokens = await exchangeTokenHash(tokenHash, tokenType)
  const userId = userIdFromSupabaseAccessToken(tokens.accessToken)
  if (!userId) throw new Error(cliText().login.noUserId)
  const email = emailFromAccessToken(tokens.accessToken)
  const refused = await signInServerAccount(out, tokens, userId, email, fromGrant, name)
  if (refused !== null) return refused
  if (fromGrant) {
    // The desktop supplies an SSH alias as a default, so a stored custom name takes precedence.
    const deviceId = await deviceIdForAccount(userId, tokens.accessToken)
    if (name) {
      const client = createGuguSupabaseClient({ schema: 'identity', headers: { Authorization: `Bearer ${tokens.accessToken}` } })
      await adoptDeviceName(client as unknown as DeviceLabelClient, deviceId, name)
    }
    out(
      `${LOGIN_RESULT_MARK}${JSON.stringify({
        userId,
        email,
        others: [],
        deviceId,
      })}`,
    )
  }
  out(cliText().login.done(email ?? userId))
  // @@@controller-starts-server - A controller runs `service install` right after login. A process started
  // here would hold the lock unsupervised with no heartbeat yet, and install must refuse to replace it.
  if (!controllerOwnsUpdates(serverHome())) {
    const { restartServerAfterLogin } = await import('./server-service')
    try { restartServerAfterLogin(out) }
    catch (error) { out(`Signed in, but the server could not be started: ${String(error)}. Run ${serverCommand()} start.`) }
  }
  out(cliText().login.next)
  return 0
}
